# OAuth2 Token Refresh Concurrency & Distributed Locking

This document describes the architecture, protocol, database schemas, and Critical User Journeys (CUJs) for **distributed OAuth2 token refresh coordination** and **CLI write serialization** in Photos Drive.

---

## 1. Executive Summary & Architectural Decisions

### The Core Problems
1. **Concurrent OAuth2 Token Refreshes:** The Python CLI (`apps/cli-client`) and Node.js Web API (`apps/web-api`) share the same Google Photos OAuth2 credentials stored in the Config Store (`photos_drive.gphotos_configs` or a local INI file). Within Web API, multiple `Cluster.fork()` workers (or horizontally scaled replicas) serve parallel gallery and MCP image requests; within the CLI, `sync`/`add` upload concurrently via `ThreadPoolExecutor` (`--parallelize-uploads`) and `clean` reconciles multiple accounts in parallel. Uncoordinated refreshes cause `401` retry storms, blind last-writer-wins overwrites, and—for future storage providers enforcing **RFC 9700 Refresh Token Rotation (RTR)** (e.g., Dropbox, OneDrive, Box)—**permanent token-family revocation**.
2. **Accidental Concurrent CLI Write Runs:** Running two mutating CLI commands simultaneously (`sync`, `add`, `delete`, `clean`, `teardown`) from two terminals or machines can race on album/media-item mutations. The second invocation blocks cleanly until the first completes.

### Key Architectural Decisions

1. **Unified `DistributedLockStore` (ShedLock Pattern with Monotonic Fencing Tokens) + Versioned Credentials**
   - A single DB-agnostic `DistributedLockStore` primitive (`photos_drive.distributed_locks` in MongoDB, or atomic `.lock` directories for local INI files, with SQL parity for future PostgreSQL/MySQL backends) solves both single-refresher mutual exclusion (`token_refresh:<accountId>`) and CLI write serialization (`cli_write`).
   - **Never delete lock rows on release:** Releasing a lock sets `owner = null` and `expires_at = EPOCH_0` (`1970-01-01T00:00:00Z`). This keeps `fencing_token` **strictly monotonically increasing forever**, eliminates delete-vs-insert races, and makes steady-state acquisition a **single atomic `findOneAndUpdate`**.
   - **Token writes are double-protected:** Every `gphotos_configs` commit checks `token_version == expectedVersion` AND `last_fencing_token < myFencingToken`, fencing out zombie processes even after long pauses or laptop sleep.
   - **CLI write lock uses short TTL (60s) + heartbeat renewal (20s):** Long-running `sync` jobs stay locked for hours while still self-healing in 60 seconds if a process is `SIGKILL`ed or loses power.

2. **Versioned Pull-Based Sync over DB Push Listeners (Free-Tier Scale-to-Zero Optimized)**
   - Because the Web API can run on free-tier hosting that scales to zero when idle, background refresh loops cannot be relied upon and cold starts are frequent.
   - **Versioned Pull** requires **0 DB queries** on the hot path, **1 indexed point-read per active worker per hour** on expiry/`401`, **0 persistent open cursors/connections** (protecting Atlas M0's connection and ops/sec budget), and **100% parity** across standalone MongoDB, Atlas M0, local INI files, and future SQL backends.

3. **Local INI File Interop (`ConfigFromFile` / `ConfigStoreFromFile`)**
   - Both Python and Node.js write canonical `read_write_*` keys (`read_write_token`, etc.) and accept both canonical and legacy `read_write_credentials_*` keys on read.
   - Cross-language coordination uses atomic `mkdir` lock directories + stale-lock rename-and-remove + temp-file `fsync` + atomic `os.replace` / `fs.promises.rename`.

---

## 2. How Versioned Pull Knows When a New Token Version Exists

A process **never polls in the background while idle**, and **does not need to know immediately** while its cached access token still works. Instead, it checks `token_version` in the Config Store on **three deterministic triggers**:

1. **Trigger 1 — Process Startup / Free-Tier Cold Wake:**
   - When a CLI command starts or Web API wakes from idle, it loads `gphotos_configs` once and caches `(access_token, refresh_token, expires_at, token_version, auth_status)`.
2. **Trigger 2 — Local Proactive Expiry Check (`now >= local.expires_at - 5 min`):**
   - Before each Google Photos API call, the process performs an in-memory clock check (**0 DB queries**).
   - Within ~5 minutes of expiry (plus `0–60s` random jitter per process/account), it executes one primary-key read (`getGPhotosConfigById`) and compares `db.token_version` against `local.token_version`:
     - **`db.token_version > local.token_version`** (and active/unexpired): Immediately adopts the newer credentials from DB — **no lock acquired, no Google OAuth call**.
     - **`db.token_version == local.token_version`**: Acquires `distributed_locks["token_refresh:<accountId>"]`, double-checks `token_version`, calls Google OAuth once, commits `v+1`, and releases the lock.
3. **Trigger 3 — Reactive HTTP `401 Unauthorized` (or `REAUTH_REQUIRED` Cooldown Check):**
   - If `expires_at` was missing (legacy DB doc), clocks drifted, an upstream token was revoked early, or the user ran `photos_drive_cli config reauthorize gphotos`, Google Photos returns **HTTP `401`**.
   - The caller passes the exact `failedVersion` used on that request into `TokenRefreshCoordinator`, which checks the DB row and either adopts a newer version or coordinates a single fenced refresh.
   - If local state recorded `auth_status == REAUTH_REQUIRED`, subsequent requests fail fast without calling Google and re-check the DB after a 5-second cooldown (`REAUTH_RECHECK_COOLDOWN`) so Web API self-heals automatically after `config reauthorize gphotos` without restarting.

### Concrete 1-Hour Timeline Example

| Time | What Happens | DB Queries | Google OAuth Calls |
|---|---|---|---|
| `10:00:00` | CLI and Web API both start and load `v5` (`AT-1`, `expires_at = 11:00`). | 1 each | 0 |
| `10:00:01 – 10:54:59` | 10,000 gallery image loads + photo uploads run using cached `AT-1`. | **0** | **0** |
| `10:55:00` | CLI hits **Trigger 2** (`now >= 10:55`). Reads DB (`v5 == v5`) → acquires `token_refresh:<id>` lock → refreshes → commits `v6` (`AT-2`, `expires_at = 12:00`) → releases lock. | 3 | **1** |
| `10:55:30` | Web API hits **Trigger 2** (or **Trigger 3 `401`** if `AT-1` was invalidated). Reads DB → sees **`db.token_version (6) > local (5)`** → adopts `v6` (`AT-2`, `expires_at = 12:00`) immediately. | 1 | **0** |
| `10:55:31 – 11:54:59` | Next 10,000 requests run using cached `AT-2`. | **0** | **0** |

---

## 3. System Design Architecture

### 3.1 Auth Domain Isolation

Photos Drive maintains **two completely isolated OAuth2 systems**. Storage token refresh coordination lives strictly in **Domain B**; **Domain A (User Login Auth)** is untouched and isolated from upstream Google Photos storage failures.

```mermaid
flowchart LR
    subgraph DomainA["Domain A: User Login Auth — Unified Stateless OAuth 2.1"]
        UI["Web UI (Angular SPA) & MCP Server"] -->|"1. OAuth 2.1 PKCE S256"| AuthRoutes["Web API /auth/v1/oauth/{register,authorize,google/callback,token}"]
        AuthRoutes -->|"Separate GCP OAuth Client (GOOGLE_CLIENT_ID)"| GoogleProfile["Google UserInfo API"]
        AuthRoutes -->|"2. Mint short-lived EdDSA JWT (sub=profile.id)"| UI
        UI -->|"3. Bearer JWT"| MW["verifyAuthentication + verifyAuthorization"]
    end

    subgraph DomainB["Domain B: Storage OAuth & CLI Locking"]
        MW --> MediaRoutes["Web API /api/v1/media-items/:id/image & /api/v1/storage/gphotos/*"]
        CLI["CLI Client (sync / add / delete / clean / teardown)"] --> CliLock["CLI Write Lock (key: cli_write, 60s TTL + 20s Heartbeat)"]
        CliLock --> CoordPy["Python TokenRefreshCoordinator + CoordinatedCredentials"]
        MediaRoutes --> CoordTs["TypeScript TokenRefreshCoordinator"]
        CoordPy <-->|"Lock: token_refresh:<id>"| LockStore["DistributedLockStore (distributed_locks / .lock dirs)"]
        CoordTs <-->|"Lock: token_refresh:<id>"| LockStore
        CliLock <-->|"Lock: cli_write"| LockStore
        CoordPy <-->|"Versioned Read + Fenced Commit"| ConfigStore["Config Store (gphotos_configs / INI)"]
        CoordTs <-->|"Versioned Read + Fenced Commit"| ConfigStore
        CoordPy -->|"Single Lease Holder Only"| OAuthEP["OAuth Token Endpoint (Google Photos / Future Providers)"]
        CoordTs -->|"Single Lease Holder Only"| OAuthEP
    end
```

### 3.2 Three-Layer Token Refresh Defense + CLI Serialization

```mermaid
flowchart TD
    subgraph CLIProc["CLI Mutating Commands (sync / add / delete / clean / teardown)"]
        C1["CLI Instance 1"] --> CLock["DistributedLockStore: cli_write (60s TTL + 20s Heartbeat)"]
        C2["Accidental CLI Instance 2"] -->|"Blocks & Polls Until CLI 1 Finishes"| CLock
        CLock -->|"Winner Proceeds (Parallel Upload / Clean Threads)"| L1C["Layer 1: Per-Account threading.RLock + failed_version Check"]
    end

    subgraph WebAPI["Web API Worker (Node.js Cluster / Free-Tier Replica)"]
        Req["N Parallel Gallery / MCP Requests"] --> L1W["Layer 1: Per-Account Singleflight Promise + failedVersion Check"]
    end

    L1W -->|"At most 1 contender per worker"| L2["Layer 2: DistributedLockStore (token_refresh:<accountId>, 30s TTL)"]
    L1C -->|"At most 1 contender per CLI process"| L2

    L2 <-->|"Monotonic Fencing Token (DB Server Clock)"| LockTable["distributed_locks (MongoDB / .lock Dir)"]
    L2 -->|"Exclusive Winner Only (HTTP Timeout 10s < Lease TTL 30s)"| Provider["OAuth2 Token Endpoint"]
    Provider -->|"access_token + rotated refresh_token + expires_in"| L2
    L2 -->|"Fenced Commit: version == expected AND last_fencing < token"| CredsTable["gphotos_configs (MongoDB / INI)"]
    CredsTable -->|"Layer 3: Versioned Pull (Startup / Proactive Margin / 401)"| L1W
    CredsTable -->|"Layer 3: Versioned Pull (Startup / Proactive Margin / 401)"| L1C
```

### 3.3 Credential Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: config init / add photos-account (token_version=0)
    ACTIVE --> REFRESHING: Acquire distributed_locks["token_refresh:<id>"] (fencing_token++)
    REFRESHING --> ACTIVE: Fenced commit on gphotos_configs (token_version++, new AT/RT/expires_at) + release lock
    REFRESHING --> ACTIVE: Transient HTTP error (5xx/429/timeout) -> release lock immediately
    REFRESHING --> ACTIVE: Process killed (SIGKILL/free-tier sleep) -> 30s lock expires -> next contender takes over
    REFRESHING --> REAUTH_REQUIRED: Permanent HTTP 400 invalid_grant -> conditional mark REAUTH_REQUIRED + release lock
    REAUTH_REQUIRED --> ACTIVE: User runs `photos_drive_cli config reauthorize gphotos` (token_version++, ACTIVE)
```

---

## 4. Implementation Map & Critical Invariants

### 4.1 Key Source Modules

| Concern | `apps/cli-client` (Python) | `apps/web-api` (TypeScript) |
|---|---|---|
| **Distributed Lock Interface** | `shared/core/locks/distributed_lock.py` | `services/core/locks/DistributedLockStore.ts` |
| **MongoDB Lock Store** | `shared/core/locks/distributed_lock_from_mongodb.py` | `services/core/locks/DistributedLockFromMongoDb.ts` |
| **File Lock Store** | `shared/core/locks/distributed_lock_from_file.py` | `services/core/locks/DistributedLockFromFile.ts` |
| **CLI Write Lock** | `shared/core/locks/cli_write_lock.py` (used in `sync`, `add`, `delete`, `clean`, `teardown`) | — |
| **Config Store (MongoDB / INI)** | `shared/core/config/config_from_mongodb.py`, `config_from_file.py` | `services/core/config/ConfigStoreFromMongoDb.ts`, `ConfigStoreFromFile.ts` |
| **Token Refresh Coordinator** | `shared/core/storage/gphotos/token_refresh_coordinator.py` (`TokenRefreshCoordinator` + `CoordinatedCredentials`) | `services/core/storage/gphotos/TokenRefreshCoordinator.ts` |
| **Storage Client & Repository** | `shared/core/storage/gphotos/clients_repository.py`, `client.py`, `media_items_client.py` | `services/core/storage/gphotos/GPhotosClientsRepository.ts`, `GPhotosClient.ts` |
| **Upstream Auth Error Mapping** | Re-raises `ReauthRequiredError` / `TokenRefreshTimeoutError` | `routes/storage/gphotos/get_gphotos_media_item_details.ts` & `routes/media_items/get_media_item_image.ts` map `ReauthRequiredError`/`TokenRefreshTimeoutError` → `503` and upstream Google `401`/`403` → `502` |

### 4.2 Critical Invariants

- **Zero manual migration for existing MongoDB databases:** Legacy `gphotos_configs` docs containing only `_id`, `name`, and `read_write_credentials` default cleanly on read (`token_version = 0`, `last_fencing_token = 0`, `auth_status = "ACTIVE"`, `expires_at = None`) and in conditional update filters (`$exists: false`).
- **Python `google-auth` naive-UTC `expiry` invariant:** `google.oauth2.credentials.Credentials.expiry` MUST be a **timezone-naive UTC `datetime`**; offset-aware UTC datetimes raise `TypeError` during comparisons. Both `ConfigFromMongoDb` and `TokenRefreshCoordinator` normalize at the boundary (`_to_naive_utc` / `_to_aware_utc`).
- **Standalone MongoDB & Atlas M0 compatibility:** All lock and credential operations use single-document atomic commands (`findOneAndUpdate`, `insertOne`, `updateOne`) and server time (`hello.localTime`), requiring no replica set or multi-document transactions. Unit/integration tests run against real MongoDB 8.0 (`testcontainers[mongodb]` in `cli-client`, `mongodb-memory-server` in `web-api`).
- **Upstream storage error isolation (Web UI & MCP Server):** Because `apps/web-ui` (`webapi-auth-request.interceptor.ts`) triggers OAuth login on any `401` from Web API and `apps/mcp-server` (`server.ts`) invalidates sessions on `401`/`403`, storage routes MUST map upstream Google `401`/`403` to `502` and `ReauthRequiredError`/`TokenRefreshTimeoutError` to `503`.
- **MCP parallel thumbnail fetches:** `apps/mcp-server` tools (`search_photos`, `search_photos_by_text`, `get_photo_details`) fetch multiple resized images in parallel (`GET /api/v1/media-items/:id/image`). `MAX_WAIT_MS = 35_000` stays safely within standard 60s MCP tool timeouts.
- **OpenTelemetry & clean shutdown:** `apps/web-api` attaches `photos_drive.token_refresh.new_version` / error status to the active OTel span, uses jittered exponential poll backoff (`100ms → 500ms`), and closes `this.vaultMongoClient` alongside metadata shard clients during `App.shutdown()`.
- **CLI `config reauthorize` never blocks on `cli_write`:** Only mutating media/album commands (`sync`, `add`, `delete`, `clean`, `teardown`) acquire `cli_write`. Read-only (`usage`, `config view`, `db dump`) and config admin commands (`config init`, `config add`, `config reauthorize`) never wait on `cli_write`.
- **Thread-safe HTTP headers in CLI uploads:** `GPhotosMediaItemsClient` passes per-request `headers={...}` dictionaries rather than mutating `self._session.headers` in place.

---

## 5. Official Standards, Distributed Systems Theory & Open-Source Evidence

| Reference / Project | Core Lesson Applied to Photos Drive |
|---|---|
| **RFC 9700 (OAuth 2.0 Security BCP)** | Under Refresh Token Rotation (RTR), sending the same refresh token twice concurrently triggers reuse detection and **revokes the entire token family**. Mutual exclusion MUST occur *before* calling `/token`. |
| **Google OAuth 2.0 Docs** | 100 active refresh tokens/user/client limit; 6-month inactivity expiry; 7-day Testing mode expiry; `google-auth` `Credentials.refresh()` is not internally thread-safe. |
| **Martin Kleppmann (*"How to do distributed locking"*)** | Pure TTL leases fail when a stalled/sleeping process wakes up after expiry and overwrites fresh state. Solved via **forever-monotonic fencing tokens** enforced on credential writes + **database server clock**. |
| **ShedLock** | Canonical DB-agnostic distributed lock table (`distributed_locks`) across MongoDB, PostgreSQL, and MySQL using database server time. |
| **Nango (`NangoHQ/nango`)** | Per-connection locking + double-checked DB reload inside the lock + atomic persistence of rotated refresh tokens. |
| **rclone (`lib/oauthutil/oauthutil.go`)** | In-process mutex + re-read before refreshing + temp-file + atomic rename for file-backed configs (plus our atomic `mkdir` lock directory to prevent cross-process races). |
| **`golang.org/x/oauth2` & Grafana** | Singleton per-account in-process singleflight coalescing so burst parallel requests issue at most 1 refresh. |
| **Supabase Auth (`GoTrue` / `auth-js`) & WorkOS** | In-process singleflight paired with storage version/conditional write checks to discard superseded updates cleanly. |

---

## 6. Database-Only Options & Push vs. Pull Comparison

### 6.1 Layer 2 Options Matrix

| Option | Strict Single-Refresher (RFC 9700 RTR)? | Serializes CLI (`sync`/`add`/etc.) Too? | Standalone Mongo & Atlas M0? | PG & MySQL Parity? | Free-Tier Scale-to-Zero Safe? | Verdict |
|---|---|---|---|---|---|---|
| **Unified `distributed_locks` Table (ShedLock + Monotonic Fencing) + Versioned Credentials** | **Yes** | **Yes (same primitive)** | **Yes** (single-doc ops, no txn) | **Yes** | **Yes** (30s token TTL / 60s CLI TTL) | **Adopted** |
| **Inline Lease on `gphotos_configs` Only** | **Yes** | No (needs separate CLI lock) | **Yes** | **Yes** | **Yes** | Superseded |
| **Native DB Pessimistic Locks (`FOR UPDATE` / Advisory / `GET_LOCK`)** | PG/MySQL only | Poor (holds DB conn for hours) | **No** | **No** | Poor (HTTP-in-TXN exhausts pools) | **Rejected** |
| **Optimistic CAS Only (No Pre-Refresh Lock)** | **No** (revokes RTR family) | **No** | **Yes** | **Yes** | **Yes** | **Rejected** |
| **Proactive Background Refresher on Web API** | Via lock | **No** | **Yes** | **Yes** | **No** (free-tier Web API sleeps when idle) | **Rejected** |

### 6.2 Push (DB Listeners) vs. Versioned Pull Efficiency

| Backend | Push Listeners | Versioned Pull + `expires_at` *(Adopted)* |
|---|---|---|
| **MongoDB Atlas M0** | Persistent cursor per worker × replica × CLI (500-conn & 100 ops/s cap); cold-start reconnect churn | **0 persistent cursors**; 1 indexed `_id` read/worker/hour |
| **Standalone MongoDB** | **Unsupported** (requires replica set) | **Works identically** |
| **PostgreSQL** | Custom trigger + dedicated non-pooled conn (breaks PgBouncer); drops events during scale-to-zero | **Works identically** over pooled connections |
| **MySQL** | **No native push** (requires external CDC) | **Works identically** |
| **Local INI File** | Flaky OS file watchers across macOS/Linux/Docker & atomic rename | **Works identically** (re-read inside atomic lock) |

---

## 7. Implementation Details & Atomic Operations

### 7.1 MongoDB (`DistributedLockFromMongoDb` & `ConfigStoreFromMongoDb` / `ConfigFromMongoDb`)

Uses `db.command({ hello: 1 })["localTime"]` on `photos_drive` (allowed for non-admin `readWrite` users on Atlas M0 and standalone `mongod`).

1. **Try Acquire (`tryAcquire(lockKey, owner, ttlSeconds, metadata)`):**
   - **Step A (Steady-state — 1 atomic op):**
     ```javascript
     const updated = await locks.findOneAndUpdate(
       { _id: lockKey, expires_at: { $lte: serverNow } },
       {
         $set: {
           owner,
           acquired_at: serverNow,
           expires_at: new Date(serverNow.getTime() + ttlSeconds * 1000),
           metadata
         },
         $inc: { fencing_token: 1 }
       },
       { returnDocument: 'after', upsert: false }
     );
     ```
   - **Step B (First-time creation only):** `insertOne` with `fencing_token: 1`; catches duplicate key error (`code === 11000`) and returns `null`. Because lock documents are never deleted, Step B runs only once in the lifetime of a `lockKey`.

2. **Renew Heartbeat (CLI `cli_write` every 20s):**
   ```javascript
   const res = await locks.updateOne(
     { _id: lockKey, owner, fencing_token: fencingToken, expires_at: { $gt: serverNow } },
     { $set: { expires_at: new Date(serverNow.getTime() + ttlSeconds * 1000) } }
   );
   return res.modifiedCount === 1;
   ```

3. **Fenced Release:**
   ```javascript
   await locks.updateOne(
     { _id: lockKey, owner, fencing_token: fencingToken },
     { $set: { owner: null, expires_at: new Date(0) } } // Epoch 0, never delete doc
   );
   ```

4. **Fenced Credential Commit on `gphotos_configs`:**
   ```javascript
   const versionFilter =
     expectedVersion === 0
       ? { $or: [{ token_version: 0 }, { token_version: { $exists: false } }] }
       : { token_version: expectedVersion };

   const fencingFilter = {
     $or: [
       { last_fencing_token: { $lt: fencingToken } },
       { last_fencing_token: { $exists: false } }
     ]
   };

   const res = await gphotosConfigs.updateOne(
     { _id: accountId, $and: [versionFilter, fencingFilter] },
     {
       $set: {
         'read_write_credentials.token': newCreds.token,
         'read_write_credentials.refresh_token': newCreds.refreshToken,
         'read_write_credentials.token_uri': newCreds.tokenUri,
         'read_write_credentials.client_id': newCreds.clientId,
         'read_write_credentials.client_secret': newCreds.clientSecret,
         'read_write_credentials.expires_at': newCreds.expiresAt, // or $unset if omitted
         last_fencing_token: fencingToken,
         auth_status: 'ACTIVE'
       },
       $inc: { token_version: 1 }
     }
   );
   return res.modifiedCount === 1;
   ```

### 7.2 Local INI File (`DistributedLockFromFile` + `ConfigFromFile` / `ConfigStoreFromFile`)

- **Cross-Language Lock Dir:** `<config_path>.<sanitized_lock_key>.lock` created atomically via `mkdir` (sanitized via `[^a-zA-Z0-9._-] → _`).
- **Owner & Monotonic Fencing Counter:** `<config_path>.<sanitized_lock_key>.fencing` stores the monotonic integer counter, and `owner.json` inside the `.lock` dir stores `{ owner, fencingToken, acquiredAt, expiresAt, metadata }` (ISO-8601 UTC timestamps).
- **Stale Lock Recovery:** If `owner.json`'s `expiresAt <= now` (or the lock dir's `mtime` exceeds `max(1.0s, ttl_seconds)` when `owner.json` is missing), atomically `rename(lockDir, lockDir + ".stale." + uuid)` and recursively remove the renamed directory before retrying `mkdir`.
- **Atomic INI Write:** Acquires `<config_path>.ini_write.lock` (`ttl = 15s`, `maxWait = 10s`, `poll = 25ms`) → re-reads latest INI from disk → mutates target section → writes `<config_path>.tmp.<pid>.<uuid>` → `fsync` → atomic `os.replace` / `fs.promises.rename`.

### 7.3 Future PostgreSQL / MySQL Parity

- **PostgreSQL Acquire:** Single-statement `INSERT INTO distributed_locks (...) ON CONFLICT (lock_key) DO UPDATE SET owner = EXCLUDED.owner, fencing_token = distributed_locks.fencing_token + 1, ... WHERE distributed_locks.expires_at <= CURRENT_TIMESTAMP RETURNING fencing_token, expires_at;`
- **MySQL 8.0+ Acquire:** 2-step `UPDATE distributed_locks SET ... WHERE lock_key = ? AND expires_at <= CURRENT_TIMESTAMP(3)` followed by `INSERT IGNORE` on `ROW_COUNT() = 0`.
- **Fenced Credential Commit (SQL):** `UPDATE gphotos_configs SET ..., token_version = token_version + 1 WHERE id = ? AND token_version = ? AND last_fencing_token < ?;`

### 7.4 CLI Command Serialization Protocol (`cli_write` Lock)

Implemented in `apps/cli-client/src/photos_drive/shared/core/locks/cli_write_lock.py`:

- **Constants:** `CLI_WRITE_LOCK_KEY = "cli_write"`, `DEFAULT_CLI_WRITE_TTL_SECONDS = 60`, `DEFAULT_CLI_WRITE_HEARTBEAT_SECONDS = 20.0`, `DEFAULT_CLI_WRITE_POLL_SECONDS = 2.0`.
- Blocks and prints the active holder's `{ command, pid, host }` while polling every 2 seconds until acquired.
- Runs a daemon heartbeat thread renewing the lease every 20 seconds; if renewal fails (`renew() == False`), sets `lock_lost_event` so `handle.ensure_still_held()` raises `CliWriteLockLostError`.
- Releases the lock cleanly in `finally` (including on `Ctrl+C`).
- Applied to `sync`, `add`, `delete`, `clean`, and `teardown`.

### 7.5 `TokenRefreshCoordinator` Protocol (TypeScript & Python)

Shared constants across both implementations:
- `LEASE_TTL = 30s`, `LEASE_HEADROOM = 15s`, `OAUTH_HTTP_TIMEOUT = 10s`
- `PROACTIVE_MARGIN = 300s` (5 min) + random jitter `0..60s`
- `WAIT_POLL_INITIAL = 100ms` → exponential backoff up to `500ms` (with jitter)
- `MAX_WAIT = 35s` (covers a crashed 30s lease + recovery)
- `REAUTH_RECHECK_COOLDOWN = 5s`

Flow for `ensureFreshCredentials(accountId, failedVersion)` / `refresh_credentials(account_id, failed_version)`:
1. **Layer 1 Singleflight:** Per-account in-process Promise map (TS) or `threading.RLock` (Python). If local cache already has `tokenVersion > failedVersion`, `authStatus == "ACTIVE"`, and is unexpired, return immediately (0 DB calls, 0 HTTP calls).
2. **Quick Versioned Pull:** Read `gphotos_configs` by ID. Adopt immediately if fresher and active; fail fast with `ReauthRequiredError` if `REAUTH_REQUIRED`.
3. **Acquire-or-Wait Loop (until `MAX_WAIT`):**
   - **If lock acquired:** Double-check `gphotos_configs` inside the lock. Verify remaining lease headroom (`>= 15s`) before calling `POST /token` with a `10s` timeout. Preserve any rotated `refresh_token` and compute `expires_at` from `expires_in`. Commit with `(expectedVersion, fencingToken)`; if fenced out, re-read and adopt the DB winner. On permanent HTTP `400 invalid_grant`, conditionally call `markGPhotosReauthRequired(expectedVersion)` and re-read DB so a stale `invalid_grant` never clobbers a newer rotated/reauthorized token. Always release the lock in `finally`.
   - **If lock held by another process:** Poll `gphotos_configs` with jittered exponential backoff (`100ms → 500ms`) until `tokenVersion > failedVersion`, `REAUTH_REQUIRED`, or lock expiry allows takeover.
4. On deadline expiry, perform one final DB check before throwing `TokenRefreshTimeoutError`.

---

## 8. Critical User Journeys (CUJs)

### CUJ 1: Simultaneous CLI `sync --parallelize-uploads` + Web API Gallery Load on Expired Token

```mermaid
sequenceDiagram
    participant CLI as CLI Client (Parallel Threads)
    participant W1 as Web API Worker 1 (30 Reqs)
    participant W2 as Web API Worker 2 (20 Reqs)
    participant Locks as distributed_locks
    participant Creds as gphotos_configs
    participant GP as OAuth Token Endpoint

    Note over CLI,W2: All hold cached token_version=5 (expired)
    CLI->>CLI: Layer 1 RLock (N threads -> 1 contender)
    W1->>W1: Layer 1 Singleflight (30 reqs -> 1 contender)
    W2->>W2: Layer 1 Singleflight (20 reqs -> 1 contender)

    par All 3 contend for token_refresh:<id>
        CLI->>Locks: tryAcquire(token_refresh:<id>, C1, 30s)
        W1->>Locks: tryAcquire(token_refresh:<id>, N1, 30s)
        W2->>Locks: tryAcquire(token_refresh:<id>, N2, 30s)
    end

    Locks-->>CLI: ACQUIRED (fencing_token=12)
    Locks-->>W1: null (held by C1)
    Locks-->>W2: null (held by C1)

    CLI->>Creds: getGPhotosConfigById(id) -> double-check still v5 (RT-1)
    CLI->>GP: POST /token (RT-1, timeout=10s)
    Note over W1,W2: Jitter-sleep 100-500ms, poll gphotos_configs
    GP-->>CLI: 200 OK (AT-2, RT-2, expires_in=3600)

    CLI->>Creds: commitRefreshedCredentials(expectedVer=5, fencing=12, AT-2, RT-2) -> v6
    CLI->>Locks: release(token_refresh:<id>, C1, fencing=12)

    W1->>Creds: getGPhotosConfigById(id) -> v6 (AT-2, expires_at)
    W2->>Creds: getGPhotosConfigById(id) -> v6 (AT-2, expires_at)
    Note over CLI,W2: All requests succeed with AT-2. Total OAuth calls: 1!
```

### CUJ 2: Accidentally Running Two Mutating CLI Commands Simultaneously

```mermaid
sequenceDiagram
    participant CLI1 as Terminal 1: photos_drive_cli sync
    participant CLI2 as Terminal 2: photos_drive_cli sync
    participant Locks as distributed_locks (key: cli_write)

    CLI1->>Locks: tryAcquire(cli_write, owner=A, ttl=60s, {cmd: sync, pid: 101})
    Locks-->>CLI1: ACQUIRED (fencing=1)
    Note over CLI1: Heartbeat thread renews cli_write every 20s

    CLI2->>Locks: tryAcquire(cli_write, owner=B, ttl=60s, {cmd: sync, pid: 202})
    Locks-->>CLI2: null (held by sync pid=101)
    Note over CLI2: Logs waiting message and polls every 2s

    Note over CLI1: Uploads photos (acquires token_refresh:<id> independently without deadlock)
    CLI1->>Locks: release(cli_write, owner=A, fencing=1) -> expires_at=EPOCH_0

    CLI2->>Locks: tryAcquire(cli_write, owner=B, ttl=60s)
    Locks-->>CLI2: ACQUIRED (fencing=2)
    Note over CLI2: Proceeds safely after CLI 1 finishes with a fresh diff
```

### CUJ 3: Free-Tier Web API Killed Mid-Refresh (`SIGKILL`) & Zombie Fencing

```mermaid
sequenceDiagram
    participant W1 as Web API Worker 1 (Killed / Zombie)
    participant W2 as Web API Worker 2 (Healthy)
    participant Locks as distributed_locks
    participant Creds as gphotos_configs
    participant GP as OAuth Token Endpoint

    W1->>Locks: tryAcquire(token_refresh:<id>) -> ACQUIRED (fencing=12, expires=T+30s)
    Note over W1: Scenario A: SIGKILL - Scenario B: Process stalls >30s
    Note over Locks: DB server clock reaches T+31s (lock expired)

    W2->>Locks: tryAcquire(token_refresh:<id>) -> ACQUIRED (fencing=13, expires=T+61s)
    W2->>GP: POST /token -> (AT-2, RT-2)
    W2->>Creds: commitRefreshedCredentials(ver=5, fencing=13, AT-2, RT-2) -> v6, last_fencing=13
    W2->>Locks: release(token_refresh:<id>, fencing=13)

    Note over W1: If Scenario B (zombie wakes up late with stale AT-old):
    W1->>Creds: commitRefreshedCredentials(ver=5, fencing=12, AT-old)
    Creds-->>W1: REJECTED (ver != 5 AND 12 < 13)
    W1->>Creds: getGPhotosConfigById(id) -> adopts v6 (AT-2, RT-2)
```

### CUJ 4: Permanent `invalid_grant` & Live `config reauthorize gphotos` Recovery
- On permanent `400 invalid_grant`, the refresher conditionally marks `auth_status = "REAUTH_REQUIRED"` and releases the lock. Web API returns HTTP `503` (never `401`/`403`), keeping Web UI and MCP sessions intact.
- Running `photos_drive_cli config reauthorize gphotos` updates `read_write_credentials`, sets `auth_status = "ACTIVE"`, and increments `token_version` (without waiting on `cli_write`). Live Web API workers discover the new version on their next 5-second cooldown check and recover automatically without restarting.

---

## 9. Automated Verification Suites

The protocol is verified by unit, integration, and multi-process E2E tests in both applications:

- **`apps/web-api`** (`pnpm test`, `100%` lines/statements/functions, `>=80%` branches):
  - `tests/services/core/locks/DistributedLockFromMongoDb.test.ts` & `DistributedLockFromFile.test.ts`
  - `tests/services/core/storage/gphotos/TokenRefreshCoordinator.test.ts`, `GPhotosClient.test.ts`, `GPhotosClientsRepository.test.ts`
  - `tests/e2e/multi_replica_token_refresh.e2e.test.ts` (multi-replica concurrent refresh collision, zombie fencing, and crash recovery against `mongodb-memory-server`)
- **`apps/cli-client`** (`uv run coverage run --source=photos_drive -m pytest`):
  - `tests/shared/core/locks/test_distributed_lock_from_mongodb.py`, `test_distributed_lock_from_file.py`, `test_inmemory_distributed_lock.py`, `test_cli_write_lock.py`
  - `tests/shared/core/storage/gphotos/test_token_refresh_coordinator.py`
  - `tests/e2e/test_cli_command_locking_e2e.py` (cross-process CLI write lock serialization, heartbeat renewal, crash expiry recovery, and `config reauthorize` non-blocking behavior against `testcontainers[mongodb]`)
