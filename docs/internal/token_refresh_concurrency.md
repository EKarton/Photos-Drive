# OAuth2 Token Refresh Concurrency & Distributed Locking: Research Report & System Design

This document analyzes concurrent OAuth2 token refresh collisions (and concurrent CLI write collisions) in **Photos Drive**, compares database-agnostic solutions grounded in official specifications and open-source systems, defines the complete system design architecture, and walks through every Critical User Journey (CUJ) to ensure zero auth breakage across MongoDB, PostgreSQL, MySQL, and local INI file configurations.

---

## 1. Executive Summary & Architectural Decisions

### The Core Problems
1. **Concurrent OAuth2 Token Refreshes:** The Python CLI (`apps/cli-client`) and Node.js Web API (`apps/web-api`) share the same Google Photos OAuth2 credentials stored in the Config Store (`photos_drive.gphotos_configs` or a local INI file). Even within a single service, Web API spawns multiple `Cluster.fork()` workers (and can scale horizontally across replicas) while serving dozens of parallel gallery requests, and the CLI uploads concurrently via `ThreadPoolExecutor` (`--parallelize-uploads`). Uncoordinated refreshes cause `401` retry storms, blind last-writer-wins overwrites, and—for future storage providers enforcing **RFC 9700 Refresh Token Rotation (RTR)** (e.g., Dropbox, OneDrive, Box)—**permanent token-family revocation**.
2. **Accidental Concurrent CLI Write Runs:** Running two mutating CLI commands simultaneously (`sync`, `add`, `delete`, `clean`, `teardown`) from two terminals or two machines can race on album/media-item mutations. The second invocation should block cleanly until the first completes.

### Key Architectural Decisions

1. **Unified `DistributedLockStore` (Option 2 — ShedLock Pattern with Monotonic Fencing Tokens) + Versioned Credentials**
   - Because Photos Drive needs **both** strict single-refresher mutual exclusion (`token_refresh:<accountId>`) **and** blocking serialization for mutating CLI commands (`cli_write`), a single reusable `distributed_locks` table/collection (and matching atomic `mkdir` lock directories for local INI files) cleanly solves both problems with one DB-agnostic primitive across MongoDB, PostgreSQL, MySQL, and INI files.
   - **Never delete lock rows on release:** Releasing a lock sets `owner = null` and `expires_at = EPOCH_0` (`1970-01-01T00:00:00Z`). This keeps `fencing_token` **strictly monotonically increasing forever**, eliminates delete-vs-insert races, and makes steady-state acquisition a **single atomic `findOneAndUpdate` / `UPDATE`**.
   - **Token writes are double-protected:** Every `gphotos_configs` commit checks `token_version == expectedVersion` AND `last_fencing_token < myFencingToken` (fencing out zombie processes even after long pauses or laptop sleep).
   - **CLI write lock uses short TTL (60s) + heartbeat renewal (20s):** Long-running `sync` jobs stay locked for hours while still self-healing in 60 seconds if a machine loses power or receives `SIGKILL`.

2. **Versioned Pull-Based Sync over DB Push Listeners (Free-Tier Scale-to-Zero Optimized)**
   - Because the Web API runs on **free-tier hosting that scales to zero / gets killed when idle**, background refresh loops cannot be relied upon, and cold starts happen frequently.
   - **Versioned Pull is strictly more efficient and portable than DB push listeners** for hourly OAuth tokens: **0 DB queries** on the hot path, **1 indexed point-read per active worker per hour** on expiry/`401`, **0 persistent open cursors/connections** (protecting Atlas M0's 500-conn / 100 ops/sec budget and Postgres PgBouncer pools), and **100% parity** across MongoDB (standalone & Atlas M0), PostgreSQL, MySQL (which has no native push listener), and INI files.

3. **Zero-Breakage Local INI File Standardization (`ConfigFromFile` / `ConfigStoreFromFile`)**
   - Standardize writes on the CLI's canonical keys (`read_write_token`, etc.) since `photos_drive_cli config init` generates user INI files, while making **both CLI and Web API readers accept both key conventions** (`read_write_token ?? read_write_credentials_token`).
   - Coordinate Python and Node.js via an **atomic `mkdir` lock directory** + stale-lock rename-and-remove + **temp-file `fsync` + atomic `rename` / `os.replace`**.

4. **Documentation Location**
   - Stored in `docs/internal/token_refresh_concurrency.md` (linked from [`docs/internal/toc.md`](./toc.md)) alongside [`architecture.md`](./architecture.md) and [`database_schema.md`](./database_schema.md).

---

## 2. How Versioned Pull Knows When a New Token Version Exists

A common question with pull-based sync is: *"If we aren't listening to DB change streams, how does a running Web API or CLI process know whether another process already refreshed the token?"*

**Core Insight:** A process **never polls in the background while idle**, and **does not need to know immediately** while its currently cached access token still works. Instead, it checks `token_version` in the Config Store on **three deterministic triggers**:

1. **Trigger 1 — Process Startup / Free-Tier Cold Wake:**
   - Every time a CLI command launches or the free-tier Web API wakes from idle sleep, it loads `gphotos_configs` once and caches `(access_token, refresh_token, expires_at, token_version, auth_status)`.
2. **Trigger 2 — Local Proactive Expiry Check (`now >= local.expires_at - 5 min`):**
   - Before every Google Photos API call, the process performs a **free in-memory clock check** (~0.001ms, **0 DB queries**).
   - Once per hour (~5 minutes before expiry, plus `0–60s` random jitter), this check becomes `true`.
   - The process executes **one primary-key read** (`getGPhotosConfigById`) and compares `db.token_version` against `local.token_version`:
     - **`db.token_version > local.token_version`** (e.g., CLI already refreshed `v5 → v6` two minutes ago): Web API immediately adopts `v6` (`AT-2`, `RT-2`, `expires_at`) from DB — **no lock acquired, no Google OAuth call!**
     - **`db.token_version == local.token_version`** (`5 == 5`): Nobody has refreshed yet. Process acquires `distributed_locks["token_refresh:<accountId>"]`, double-checks `token_version`, calls Google OAuth once, commits `v6`, and releases the lock.
3. **Trigger 3 — Reactive HTTP `401 Unauthorized` (or `REAUTH_REQUIRED` Cooldown Check):**
   - If `expires_at` was missing (legacy DB doc), a future provider revoked `AT-1` immediately on rotation, clocks drifted, or the user ran `photos_drive_cli config reauthorize gphotos`, Google Photos returns **HTTP `401`**.
   - The process passes the exact `failedVersion` (`5`) used by that request into `TokenRefreshCoordinator`, which reads the DB row:
     - **`db.token_version > failedVersion`** (`6 > 5`): Immediately adopts `v6` and retries the request once (**0 calls to Google OAuth**).
     - **`db.token_version == failedVersion`** (`5 == 5`): Acquires the lock, re-checks `token_version`, refreshes once, commits `v6`, and retries.
   - *(If local cache previously recorded `auth_status == REAUTH_REQUIRED`, subsequent requests re-check the DB after a short 5-second cooldown—never calling Google—so the moment a user runs `config reauthorize gphotos`, Web API automatically sees `token_version` jumped and `auth_status == ACTIVE` without restarting!)*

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

### 3.1 Auth Domain Isolation (Why Web UI User Login Cannot Break)

Photos Drive has **two completely isolated OAuth2 systems**. All changes stay strictly within **Domain B (Storage Account OAuth)** and **CLI Write Serialization**; **Domain A (Web UI Login Auth)** is completely untouched.

```mermaid
flowchart LR
    subgraph DomainA["Domain A: User Login Auth — Web UI & MCP/CLI PKCE (UNTOUCHED)"]
        UI["Web UI (Angular SPA) & MCP Server"] -->|"1. Google Sign-In / PKCE"| AuthRoutes["Web API /auth/v1/google* & /cli-auth/*"]
        AuthRoutes -->|"Separate GCP OAuth Client (GOOGLE_CLIENT_ID)"| GoogleProfile["Google UserInfo API"]
        AuthRoutes -->|"2. Mint 1h EdDSA JWT (sub=profile.id)"| UI
        UI -->|"3. Bearer JWT"| MW["verifyAuthentication + verifyAuthorization"]
    end

    subgraph DomainB["Domain B: Storage OAuth & CLI Locking (CONCURRENCY-HARDENED)"]
        MW --> MediaRoutes["Web API /api/v1/media-items/:id/image & /storage/gphotos/*"]
        CLI["CLI Client (sync / add / delete / clean / teardown)"] --> CliLock["CLI Write Lock (key: cli_write, 60s TTL + 20s Heartbeat)"]
        CliLock --> CoordPy["Python TokenRefreshCoordinator"]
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
        CLock -->|"Winner Proceeds (M Parallel Upload Threads)"| L1C["Layer 1: Per-Account threading.RLock + failedVersion Check"]
    end

    subgraph WebAPI["Web API Worker (Node.js Cluster / Free-Tier Replica)"]
        Req["N Parallel Gallery Requests"] --> L1W["Layer 1: Per-Account Singleflight Promise + failedVersion Check"]
    end

    L1W -->|"At most 1 contender per worker"| L2["Layer 2: DistributedLockStore (token_refresh:<accountId>, 30s TTL)"]
    L1C -->|"At most 1 contender per CLI process"| L2

    L2 <-->|"Monotonic Fencing Token (DB Server Clock)"| LockTable["distributed_locks (Mongo / PG / MySQL / .lock Dir)"]
    L2 -->|"Exclusive Winner Only (HTTP Timeout 10s < Lease TTL 30s)"| Provider["OAuth2 Token Endpoint"]
    Provider -->|"access_token + rotated refresh_token + expires_in"| L2
    L2 -->|"Fenced Commit: version == expected AND last_fencing < token"| CredsTable["gphotos_configs (Mongo / PG / MySQL / INI)"]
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
    REFRESHING --> REAUTH_REQUIRED: Permanent HTTP 400 invalid_grant -> mark REAUTH_REQUIRED + release lock
    REAUTH_REQUIRED --> ACTIVE: User runs `photos_drive_cli config reauthorize gphotos` (token_version++, ACTIVE)
```

---

## 4. Codebase Audit: Existing Bugs & Must-Preserve Invariants

### 4.1 Existing Concurrency & Auth Bugs Identified
1. **No cross-process reload or persistence metadata:** `ConfigStoreFromMongoDb.ts` and `config_from_mongodb.py` do not persist `expires_at`, `token_version`, `last_fencing_token`, or `auth_status`, and never reload credentials after startup.
2. **Web API intra-process refresh storm:** `apps/web-api/src/services/core/storage/gphotos/GPhotosClient.ts` has no in-flight promise coalescing; N concurrent `401` responses trigger N simultaneous token refreshes.
3. **Web API un-awaited DB write & dropped rotated refresh token:** `GPhotosClientsRepository.ts` calls `vault.updateGPhotosConfig(...)` without `await`/`return`, and `GPhotosClient.ts` ignores `response.data['refresh_token']` and `response.data['expires_in']`.
4. **Web API unclosed Config `MongoClient`:** `apps/web-api/src/app.ts` (`shutdown()`) closes `this.server` and metadata DB clients (before `shutdownTelemetry()` on `SIGINT`/`SIGTERM`), but still instantiates the Config Store `MongoClient` inline without closing it on shutdown.
5. **Web API upstream Google `401`/`403` passthrough bug (breaks Web UI & MCP Server auth!):** Both `get_gphotos_media_item_details.ts` and `get_media_item_image.ts` forward `err.response?.status ?? 500` on `AxiosError`. Because `apps/web-ui` (`webapi-auth-request.interceptor.ts`) redirects to Google Sign-In on *any* `401` and `apps/mcp-server` (`server.ts`) clears the user's session on *any* `401`/`403`, an upstream Google Photos auth error falsely logs out users (or causes a Web UI redirect loop). Upstream storage auth failures must map to `502`/`503`, never `401`/`403`.
6. **CLI multi-threaded hazards (`sync`/`add` AND PR #319 `clean`):** `GPhotosMediaItemParallelUploaderImpl` (`backup/gphotos_uploader.py`) shares one `AuthorizedSession` / `ListenableCredentials` across `ThreadPoolExecutor` threads with no lock, `GPhotosMediaItemsClient` (`media_items_client.py`) mutates `self._session.headers` in-place per upload chunk, and PR #319's `SystemCleaner` (`clean/clean_system.py`) now runs parallel `ThreadPoolExecutor` threads across *multiple* GPhotos accounts simultaneously (which can race on `ConfigFromFile.flush()` if two accounts refresh at once).
7. **CLI swallowed refresh errors:** `ListenableCredentials.refresh()` (`client.py`) catches `Exception` and never re-raises it.
8. **INI file key divergence & non-atomic writes:** `config_from_file.py` writes `read_write_token` while `ConfigStoreFromFile.ts` reads `read_write_credentials_token`; both overwrite the INI file in place.

### 4.2 Critical Invariants That Must Not Break
- **Zero manual migration for existing MongoDB databases:** Legacy `gphotos_configs` docs only contain `_id`, `name`, and `read_write_credentials` (5 keys; `read_only_credentials` was already removed in PR #275). All new fields (`expires_at`, `token_version`, `last_fencing_token`, `auth_status`) default cleanly on read and in conditional update filters (`$exists: false`).
- **Python `google-auth` naive-UTC `expiry` invariant:** `google.oauth2.credentials.Credentials.expiry` MUST be a **timezone-naive UTC `datetime`**; assigning an offset-aware UTC `datetime` raises `TypeError: can't compare offset-naive and offset-aware datetimes`. Always normalize at the store boundary (`to_naive_utc` / `to_aware_utc`).
- **Python `mongomock` compatibility:** `apps/cli-client` unit tests use `mongomock` (no aggregation-pipeline updates or `$$NOW`), which **does** fully support standard `_id` unique index, `find_one_and_update`, `insert_one` (`DuplicateKeyError`), `$set`, `$inc`, `$or`, `$lte`, and `$exists`.
- **Web API OpenTelemetry & `mongodb-memory-server` & 100% Jest coverage gate:** `apps/web-api` now runs `@opentelemetry/instrumentation-mongodb` + `HttpInstrumentation` + `PinoInstrumentation` in worker processes; jittered exponential poll backoff (`100ms → 500ms`) prevents noisy MongoDB span bursts during lock contention, and refresh/lock events can attach lightweight attributes to the active OTel span. Tests run standalone `mongod` via `mongodb-memory-server` and enforce `lines: 100%, statements: 100%, functions: 100%, branches: 80%` plus `eslint-plugin-security`.
- **MCP Server compatibility (`apps/mcp-server`):** AI agents routinely call `get_photo_image` in parallel (hitting `GET /api/v1/media-items/:id/image` concurrently with ~60s tool timeouts). `MAX_WAIT_MS = 35_000` stays safely within MCP tool timeouts, and mapping upstream Google auth errors to `502`/`503` prevents MCP from clearing the user's session.
- **CLI `config view` (`dataclasses.asdict`):** `GPhotosConfig` must remain pure serializable data.
- **CLI zero-arg `GPhotosClientsRepository()` & `FakeGPhotosClient`:** Keep zero-arg construction intact for all 9 CLI command test suites.
- **CLI `config reauthorize` must NEVER block on `cli_write`:** Only media/album mutating commands (`sync`, `add`, `delete`, `clean`, `teardown`) acquire `cli_write` (in `sync`/`clean` before diffing so remote albums cannot drift while the user reviews the diff; in `teardown` right after confirmation). Read-only (`usage`, `config view`, `db dump`) and config admin (`config init`, `config add`, `config reauthorize`) never block on `cli_write`.
- **CLI CI PyPI version-bump gate (PR #276):** Every PR modifying `apps/cli-client` must bump `version` in `pyproject.toml` and `uv.lock` via `uv version --bump patch`.

---

## 5. Official Standards, Distributed Systems Theory & Open-Source Evidence

| Reference / Project | Core Lesson Applied to Photos Drive |
|---|---|
| **RFC 9700 (OAuth 2.0 Security BCP)** | Under Refresh Token Rotation (RTR), sending the same refresh token twice concurrently triggers reuse detection and **revokes the entire token family**. Mutual exclusion MUST occur *before* calling `/token`. |
| **Google OAuth 2.0 Docs** | 100 active refresh tokens/user/client limit; 6-month inactivity expiry; 7-day Testing mode expiry; `google-auth-library-python` `Credentials.refresh()` is not internally thread-safe. |
| **Martin Kleppmann (*"How to do distributed locking"*)** | Pure TTL leases fail when a stalled/sleeping process wakes up after expiry and overwrites fresh state. Solved via **forever-monotonic fencing tokens** enforced on credential writes + **database server clock**. |
| **ShedLock** (Open Source) | Canonical DB-agnostic distributed lock table (`distributed_locks`) across MongoDB, PostgreSQL, and MySQL using database server time (`.usingDbTime()`). |
| **Nango (`NangoHQ/nango`)** | Open-source OAuth manager using per-connection locking + double-checked DB reload inside the lock + atomic persistence of rotated refresh tokens. |
| **rclone (`lib/oauthutil/oauthutil.go`)** | In-process `sync.Mutex` + `reReadToken()` before refreshing + temp-file + atomic `os.Rename` for file-backed configs (adding our atomic `mkdir` lock eliminates rclone's documented `invalid_grant` race on strict-rotation providers). |
| **`golang.org/x/oauth2` & Grafana** | Singleton per-account in-process mutex / `singleflight` coalescing so burst parallel requests issue at most 1 refresh. |
| **Supabase Auth (`GoTrue` / `auth-js`) & WorkOS** | In-process singleflight (`refreshingDeferred`) paired with storage version/conditional write checks to discard superseded updates cleanly. |

---

## 6. Database-Only Options & Push vs. Pull Comparison

### 6.1 Layer 2 Options Matrix

| Option | Strict Single-Refresher (RFC 9700 RTR)? | Serializes CLI (`sync`/`add`/etc.) Too? | Standalone Mongo & Atlas M0? | PG & MySQL Parity? | Free-Tier Scale-to-Zero Safe? | Verdict |
|---|---|---|---|---|---|---|
| **Option 2: Unified `distributed_locks` Table (ShedLock + Monotonic Fencing) + Versioned Credentials** | **Yes** | **Yes (same primitive!)** | **Yes** (single-doc ops, no txn) | **Yes** | **Yes** (30s token TTL / 60s CLI TTL) | **Recommended** |
| **Option 1: Inline Lease on `gphotos_configs` Only** | **Yes** | No (still needs separate lock table for CLI) | **Yes** | **Yes** | **Yes** | Superseded by Option 2 once CLI serialization is needed |
| **Option 3: Native DB Pessimistic Locks (`FOR UPDATE` / Advisory / `GET_LOCK`)** | PG/MySQL only | Poor (holds DB conn for hours!) | **No** | **No** | Poor (HTTP-in-TXN exhausts pools) | **Reject** |
| **Option 4: Optimistic CAS Only (No Pre-Refresh Lock)** | **No** (revokes RTR family) | **No** | **Yes** | **Yes** | **Yes** | **Reject** |
| **Option 5: Proactive Background Refresher on Web API** | Via lock | **No** | **Yes** | **Yes** | **No** (free-tier Web API sleeps/dies when idle) | **Reject** |

### 6.2 Push (DB Listeners) vs. Versioned Pull Efficiency

| Backend | Push Listeners | Versioned Pull + `expires_at` *(Recommended)* |
|---|---|---|
| **MongoDB Atlas M0** | Persistent cursor per worker × replica × CLI (500-conn & 100 ops/s cap); cold-start reconnect churn | **0 persistent cursors**; 1 indexed `_id` read/worker/hour |
| **Standalone MongoDB** | **Unsupported** (requires replica set) | **Works identically** |
| **PostgreSQL** | Custom trigger + dedicated non-pooled conn (breaks PgBouncer); at-most-once drops events during free-tier sleep | **Works identically** over pooled connections |
| **MySQL** | **No native push** (requires external Debezium CDC) | **Works identically** |
| **Local INI File** | Flaky OS file watchers across macOS/Linux/Docker & atomic rename | **Works identically** (re-read inside atomic lock) |

---

## 7. End-to-End (E2E) Implementation Design

### 7.1 Canonical Data Schemas Across All 4 Backends

#### 1. `distributed_locks` (MongoDB Collection / SQL Table)
- **MongoDB (`photos_drive.distributed_locks`):**
  ```json
  {
    "_id": "token_refresh:65f1a2b3c4d5e6f7a8b9c0d1",  // or "cli_write"
    "owner": "uuid-v4-per-attempt",                   // null when released
    "fencing_token": 14,                              // monotonic forever (never deleted!)
    "acquired_at": ISODate("2026-12-26T04:00:00Z"),
    "expires_at": ISODate("2026-12-26T04:00:30Z"),    // Epoch 0 (1970-01-01Z) when released
    "metadata": { "command": "sync", "host": "macbook", "pid": 41290 }
  }
  ```
- **PostgreSQL / MySQL (`distributed_locks`):**
  ```sql
  CREATE TABLE distributed_locks (
    lock_key       VARCHAR(128) PRIMARY KEY,
    owner          VARCHAR(128) NULL,
    fencing_token  BIGINT       NOT NULL DEFAULT 1,
    acquired_at    TIMESTAMP(3) NULL,
    expires_at     TIMESTAMP(3) NOT NULL,
    metadata_json  TEXT         NULL
  );
  ```

#### 2. `gphotos_configs` (Backward-Compatible Additive Fields — Zero Migration)
- **MongoDB (`photos_drive.gphotos_configs`):**
  ```json
  {
    "_id": ObjectId("..."),
    "name": "bob@gmail.com",
    "read_write_credentials": {
      "token": "<access_token>",
      "refresh_token": "<refresh_token>",
      "token_uri": "https://oauth2.googleapis.com/token",
      "client_id": "<client_id>",
      "client_secret": "<client_secret>",
      "expires_at": ISODate("2026-12-26T05:00:00Z")
    },
    "token_version": 1,
    "last_fencing_token": 14,
    "auth_status": "ACTIVE"
  }
  ```
  *(Note: `read_only_credentials` was already removed in PR #275; any legacy documents that still carry it are ignored cleanly on read.)*
- **PostgreSQL / MySQL (`gphotos_configs`):** Same 5 credential columns (`rw_token`, `rw_refresh_token`, `rw_token_uri`, `rw_client_id`, `rw_client_secret`) plus `rw_expires_at TIMESTAMP(3) NULL`, `token_version BIGINT NOT NULL DEFAULT 0`, `last_fencing_token BIGINT NOT NULL DEFAULT 0`, `auth_status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'`.
- **Local INI File (`config.ini`):** Canonical keys (`read_write_token`, `read_write_refresh_token`, `read_write_token_uri`, `read_write_client_id`, `read_write_client_secret`, plus optional `read_write_expires_at`, `token_version`, `last_fencing_token`, `auth_status`), with dual-read fallback for legacy Web API `read_write_credentials_*` keys (and ignoring any vestigial `read_only_*` keys in old INI files).

### 7.2 Exact Atomic Operations (MongoDB, PostgreSQL, MySQL, Local INI)

#### MongoDB (`DistributedLockFromMongoDb`)
Uses `db.command({ hello: 1 })["localTime"]` on `photos_drive` (allowed for non-admin `readWrite` users on Atlas M0 & standalone `mongod`; falls back to local UTC only under `mongomock`).

1. **Try Acquire (`tryAcquire(lockKey, owner, ttlSeconds, metadata)`):**
   - **Step A (Steady-state path — 1 atomic op):**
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
     if (updated) return { lockKey, owner, fencingToken: updated.fencing_token, expiresAt: updated.expires_at };
     ```
   - **Step B (First-time creation only):**
     ```javascript
     try {
       await locks.insertOne({
         _id: lockKey,
         owner,
         fencing_token: 1,
         acquired_at: serverNow,
         expires_at: new Date(serverNow.getTime() + ttlSeconds * 1000),
         metadata
       });
       return { lockKey, owner, fencingToken: 1, expiresAt };
     } catch (err) {
       if (err?.code === 11000) return null; // Another process created/holds an unexpired lock
       throw err;
     }
     ```
   - *Why this is 100% atomic & race-free:* `_id` always has a built-in unique index in MongoDB and `mongomock`. Because lock docs are **never deleted**, Step B only runs once in the lifetime of a `lockKey`, and `fencing_token` increases monotonically forever.

2. **Renew Heartbeat (Used by CLI `cli_write` every 20s):**
   ```javascript
   const res = await locks.updateOne(
     { _id: lockKey, owner, fencing_token: fencingToken, expires_at: { $gt: serverNow } },
     { $set: { expires_at: new Date(serverNow.getTime() + ttlSeconds * 1000) } }
   );
   return res.modifiedCount === 1; // false => lock was lost (e.g. laptop slept >60s) -> abort CLI!
   ```

3. **Fenced Release (`release(lockKey, owner, fencingToken)`):**
   ```javascript
   await locks.updateOne(
     { _id: lockKey, owner, fencing_token: fencingToken },
     { $set: { owner: null, expires_at: new Date(0) } } // Epoch 0, never delete doc!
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
         'read_write_credentials.expires_at': newCreds.expiresAt,
         last_fencing_token: fencingToken,
         auth_status: 'ACTIVE'
       },
       $inc: { token_version: 1 }
     }
   );
   return res.modifiedCount === 1;
   ```

#### PostgreSQL & MySQL (Drop-In SQL Parity)
- **PostgreSQL Acquire (1 atomic statement):**
  ```sql
  INSERT INTO distributed_locks (lock_key, owner, fencing_token, acquired_at, expires_at, metadata_json)
  VALUES ($1, $2, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + make_interval(secs => $3), $4)
  ON CONFLICT (lock_key) DO UPDATE
    SET owner         = EXCLUDED.owner,
        fencing_token = distributed_locks.fencing_token + 1,
        acquired_at   = CURRENT_TIMESTAMP,
        expires_at    = CURRENT_TIMESTAMP + make_interval(secs => $3),
        metadata_json = EXCLUDED.metadata_json
    WHERE distributed_locks.expires_at <= CURRENT_TIMESTAMP
  RETURNING fencing_token, expires_at;
  ```
- **MySQL 8.0+ Acquire (2-step atomic, identical to MongoDB):**
  ```sql
  UPDATE distributed_locks
  SET owner         = ?,
      fencing_token = fencing_token + 1,
      acquired_at   = CURRENT_TIMESTAMP(3),
      expires_at    = DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL ? SECOND),
      metadata_json = ?
  WHERE lock_key = ? AND expires_at <= CURRENT_TIMESTAMP(3);
  -- If ROW_COUNT() = 0, run INSERT IGNORE INTO distributed_locks (...) and check ROW_COUNT() = 1.
  ```
- **Fenced Credential Commit (PostgreSQL & MySQL):**
  ```sql
  UPDATE gphotos_configs
  SET rw_token           = ?,
      rw_refresh_token   = COALESCE(?, rw_refresh_token),
      rw_expires_at      = ?,
      last_fencing_token = ?,
      auth_status        = 'ACTIVE',
      token_version      = token_version + 1
  WHERE id = ?
    AND token_version = ?
    AND last_fencing_token < ?;
  ```

#### Local INI File (`DistributedLockFromFile` + `ConfigFromFile` / `ConfigStoreFromFile`)
- **Cross-Language Lock Dir:** `<config_path>.<sanitized_lock_key>.lock` created atomically via `mkdir` (works identically in Python and Node.js across macOS, Linux, Windows).
- **Owner & Monotonic Fencing Counter:** Store `<config_path>.<sanitized_lock_key>.fencing` (small counter file) and `owner.json` inside the `.lock` dir (`{ owner, fencingToken, expiresAtMs, metadata }`).
- **Stale Lock Recovery:** If `owner.json` `expiresAtMs <= now` (or dir mtime > TTL), atomically `rename(lockDir, lockDir + ".stale." + uuid)` and remove the renamed dir before retrying `mkdir`.
- **Atomic INI Write:** Under short `<config_path>.ini_write.lock`: re-read latest INI from disk → update only target section & bump `token_version` → write `<config_path>.tmp.<pid>.<uuid>` → `fsync` → atomic `os.replace` / `fs.promises.rename`.

### 7.3 CLI Command Serialization Protocol (`cli_write` Lock)

```text
Constants:
  CLI_LOCK_KEY           = "cli_write"
  CLI_LEASE_TTL_SECONDS  = 60
  CLI_HEARTBEAT_SECONDS  = 20
  CLI_WAIT_POLL_SECONDS  = 2.0

Context Manager acquire_cli_write_lock(lock_store, command_name):
  1. owner = uuidv4()
  2. metadata = { command: command_name, host: socket.gethostname(), pid: os.getpid() }
  3. Loop until acquired:
       lease = lock_store.try_acquire(CLI_LOCK_KEY, owner, CLI_LEASE_TTL_SECONDS, metadata)
       if lease: break
       holder = lock_store.get_lock_info(CLI_LOCK_KEY)
       if first time waiting:
         print(f"Waiting for another CLI command ({holder.command} on {holder.host}, pid={holder.pid}) to finish... (Press Ctrl+C to cancel)")
       time.sleep(CLI_WAIT_POLL_SECONDS)
  4. Start daemon heartbeat thread:
       every 20s:
         ok = lock_store.renew(CLI_LOCK_KEY, owner, lease.fencing_token, CLI_LEASE_TTL_SECONDS)
         if not ok: set lock_lost_event and log error
  5. try:
       yield CliLockHandle(lease, lock_lost_event)
     finally:
       stop heartbeat thread
       lock_store.release(CLI_LOCK_KEY, owner, lease.fencing_token)
```
- **Applied to mutating commands:** `sync`, `add`, `delete`, `clean`, `teardown`.
- **NOT applied to:** `usage`, `config view`, `db dump`, `config init`, `config add`, `config reauthorize` (so you can inspect status or re-authorize a revoked account without being blocked by a running sync!).

### 7.4 `TokenRefreshCoordinator` Algorithm (TypeScript & Python)

```text
Constants:
  TOKEN_LEASE_TTL_SECONDS  = 30
  OAUTH_HTTP_TIMEOUT_MS    = 10_000   (strictly < 30s - 15s headroom)
  PROACTIVE_MARGIN_SECONDS = 300      (5 min + random jitter 0..60s)
  WAIT_POLL_INITIAL_MS     = 100      (exponential backoff up to 500ms + jitter)
  MAX_WAIT_MS              = 35_000   (covers 1 crashed 30s lease + recovery)
  REAUTH_RECHECK_MS        = 5_000    (re-check DB for config reauthorize recovery)

Algorithm ensureFreshToken(accountId, failedVersion):
  1. [Layer 1 Singleflight]
     - Acquire per-account in-process singleflight (TS: Promise map; Py: threading.RLock).
     - If local.tokenVersion > failedVersion and local.authStatus == "ACTIVE":
         return local.credentials immediately (0 DB calls, 0 HTTP calls!)

  2. [Quick DB Version Check]
     - latest = configStore.getGPhotosConfigById(accountId)
     - If latest.tokenVersion > failedVersion and latest.authStatus == "ACTIVE":
         update local cache and return latest.credentials
     - If latest.authStatus == "REAUTH_REQUIRED":
         cache REAUTH_REQUIRED (with 5s recheck timestamp) and throw ReauthRequiredError

  3. [Acquire-or-Wait Loop until deadline (now + MAX_WAIT_MS)]
     - lockKey = "token_refresh:" + accountId
     - owner = uuidv4()
     - lease = lockStore.tryAcquire(lockKey, owner, TOKEN_LEASE_TTL_SECONDS)

     - IF lease != null (WE WON THE LOCK):
         try:
           a. [Double-Check Inside Lock!]
              fresh = configStore.getGPhotosConfigById(accountId)
              if fresh.tokenVersion > failedVersion and fresh.authStatus == "ACTIVE":
                update local cache and return fresh.credentials
              if fresh.authStatus == "REAUTH_REQUIRED":
                throw ReauthRequiredError
           b. Check local monotonic elapsed < (TOKEN_LEASE_TTL_SECONDS - 15s).
           c. Call OAuth POST /token using fresh.credentials.refreshToken (timeout = 10s).
           d. Compute newExpiresAt = now + response.expires_in; preserve rotated refresh_token if returned.
           e. committed = configStore.commitRefreshedCredentials(
                accountId, expectedVersion=fresh.tokenVersion,
                fencingToken=lease.fencingToken, newCredentials=newCreds
              )
           f. If committed:
                update local cache (tokenVersion = fresh.tokenVersion + 1)
                return newCreds
              Else (fenced out after a pause!):
                latest = configStore.getGPhotosConfigById(accountId)
                update local cache and return latest.credentials
         catch err:
           if isInvalidGrant(err):
             configStore.markGPhotosReauthRequired(accountId, expectedVersion=fresh.tokenVersion)
           rethrow err
         finally:
           lockStore.release(lockKey, owner, lease.fencingToken)

     - ELSE (ANOTHER PROCESS HOLDS LOCK):
         a. latest = configStore.getGPhotosConfigById(accountId)
         b. If latest.tokenVersion > failedVersion and latest.authStatus == "ACTIVE":
              update local cache and return latest.credentials
         c. If latest.authStatus == "REAUTH_REQUIRED":
              throw ReauthRequiredError
         d. Sleep jittered backoff (100ms -> 200ms -> 400ms -> 500ms) and loop!

  4. If deadline exceeded -> throw TokenRefreshTimeoutError.
```

---

## 8. Critical User Journeys (CUJs) Walkthrough

### CUJ 1: First-Time Setup & Adding Storage Accounts (`config init` / `config add photos-account`)
- `InstalledAppFlow` returns `Credentials` with `token`, `refresh_token`, and `expiry` already set. `add_gphotos_config()` saves the 5 `read_write_credentials` fields plus `expires_at`, `token_version = 0`, `last_fencing_token = 0`, and `auth_status = "ACTIVE"`. Zero change to interactive CLI prompts.

### CUJ 2: Web UI User Login & Browsing Photos (Including Free-Tier Cold Start)
- Web UI login (`/auth/v1/google*` → EdDSA JWT) is 100% untouched. On free-tier cold wake, Web API loads `gphotos_configs` once and serves parallel gallery requests with **0 DB queries** while `now < expires_at - proactiveMargin`.

### CUJ 3: Simultaneous CLI `sync --parallelize-uploads` + Web API Gallery Load on Expired Token

```mermaid
sequenceDiagram
    participant CLI as CLI Client (8 Upload Threads)
    participant W1 as Web API Worker 1 (30 Gallery Reqs)
    participant W2 as Web API Worker 2 (20 Gallery Reqs)
    participant Locks as distributed_locks
    participant Creds as gphotos_configs
    participant GP as OAuth Token Endpoint

    Note over CLI,W2: All hold cached token_version=5 (expired)
    CLI->>CLI: Layer 1 RLock (8 threads -> 1 contender)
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
    Note over W1,W2: Jitter-sleep 150-250ms, poll gphotos_configs
    GP-->>CLI: 200 OK (AT-2, RT-2, expires_in=3600)

    CLI->>Creds: commitRefreshedCredentials(expectedVer=5, fencing=12, AT-2, RT-2) -> v6
    CLI->>Locks: release(token_refresh:<id>, C1, fencing=12)

    W1->>Creds: getGPhotosConfigById(id) -> v6 (AT-2, expires_at)
    W2->>Creds: getGPhotosConfigById(id) -> v6 (AT-2, expires_at)
    Note over CLI,W2: All 58 requests/uploads succeed with AT-2. Total OAuth calls: 1!
```
- **Secondary In-Flight `401` Guard:** Any in-flight request that started with `AT-1` (`v5`) and gets `401` 50ms after `v6` was committed sees `local.tokenVersion (6) > failedVersion (5)` and immediately retries with `AT-2` (**0 DB calls, 0 OAuth calls**).

### CUJ 4: Accidentally Running CLI Twice (`sync` + `sync`, or `sync` + `add` / `delete` / `clean`)

```mermaid
sequenceDiagram
    participant CLI1 as Terminal 1: photos_drive_cli sync
    participant CLI2 as Terminal 2: photos_drive_cli sync (Accidental)
    participant Locks as distributed_locks (key: cli_write)

    CLI1->>Locks: tryAcquire(cli_write, owner=A, ttl=60s, {cmd: sync, pid: 101})
    Locks-->>CLI1: ACQUIRED (fencing=1)
    Note over CLI1: Heartbeat thread renews cli_write every 20s

    CLI2->>Locks: tryAcquire(cli_write, owner=B, ttl=60s, {cmd: sync, pid: 202})
    Locks-->>CLI2: null (held by sync pid=101)
    Note over CLI2: Logs waiting message (sync pid=101) and polls every 2s until released

    Note over CLI1: Uploads photos (can still acquire token_refresh:<id> without deadlock!)
    CLI1->>Locks: release(cli_write, owner=A, fencing=1) -> expires_at=EPOCH_0

    CLI2->>Locks: tryAcquire(cli_write, owner=B, ttl=60s)
    Locks-->>CLI2: ACQUIRED (fencing=2)
    Note over CLI2: Proceeds safely after CLI 1 finishes (sees fresh diff with no duplicate uploads!)
```
- **Crash Safety:** If Terminal 1 is `SIGKILL`ed or the laptop dies, its heartbeat stops; `cli_write` expires automatically after 60s and Terminal 2 takes over cleanly.
- **No Self-Deadlock on Token Refresh or Re-Auth:** `token_refresh:<accountId>` uses a separate lock key from `cli_write`, and `config reauthorize gphotos` never waits on `cli_write`.

### CUJ 5: Multi-User & Horizontally Scaled Web API Replicas (Node Cluster + Multiple Containers)
- Token locks are scoped **per `accountId`** (`token_refresh:<accountId>`). User A refreshing never blocks User B; all Node `Cluster` workers and containers coordinate uniformly via the DB.

### CUJ 6: Free-Tier Web API Killed Mid-Refresh (`SIGKILL`) & Laptop Sleep (Zombie Fencing)

```mermaid
sequenceDiagram
    participant W1 as Web API Worker 1 (Killed / Zombie)
    participant W2 as Web API Worker 2 (Healthy)
    participant Locks as distributed_locks
    participant Creds as gphotos_configs
    participant GP as OAuth Token Endpoint

    W1->>Locks: tryAcquire(token_refresh:<id>) -> ACQUIRED (fencing=12, expires=T+30s)
    Note over W1: Scenario A: Free-tier SIGKILL - Scenario B: Laptop sleeps 45s
    Note over Locks: DB server clock reaches T+31s (lock expired)

    W2->>Locks: tryAcquire(token_refresh:<id>) -> ACQUIRED (fencing=13, expires=T+61s)
    W2->>GP: POST /token -> (AT-2, RT-2)
    W2->>Creds: commitRefreshedCredentials(ver=5, fencing=13, AT-2, RT-2) -> v6, last_fencing=13
    W2->>Locks: release(token_refresh:<id>, fencing=13)

    Note over W1: If Scenario B (zombie wakes up late with stale AT-old):
    W1->>Creds: commitRefreshedCredentials(ver=5, fencing=12, AT-old)
    Creds-->>W1: REJECTED (ver != 5 AND 12 < 13)
    W1->>Creds: getGPhotosConfigById(id) -> adopts v6 (AT-2, RT-2)!
```

### CUJ 7: Manual `photos_drive_cli config reauthorize gphotos` While Web API Is Live
- `update_gphotos_config()` updates credentials, sets `auth_status = "ACTIVE"`, and increments `token_version`. Live Web API workers see the higher `token_version` on their next `401`, proactive refresh, or 5-second `REAUTH_REQUIRED` recheck and self-heal with zero restart.

### CUJ 8: Permanent `400 invalid_grant` vs. Transient `503` / Network Timeout
- **Permanent `400 invalid_grant`:** Marks `auth_status = "REAUTH_REQUIRED"` and releases the lock. Waiting workers fail fast with `ReauthRequiredError`, which Web API routes translate to **HTTP `503 Service Unavailable`** (and any remaining upstream Google `401`/`403` after retry translates to **HTTP `502 Bad Gateway`**) — so neither Web UI nor MCP Server falsely signs the user out! Running `config reauthorize gphotos` restores `ACTIVE`.
- **Transient `503` / `429` / timeout:** Immediately releases the lock in `finally` without marking `REAUTH_REQUIRED`, letting retries succeed cleanly.

### CUJ 9: Zero-Downtime Upgrade & Rollout Runbook (Existing MongoDB & Local INI Files)
- **Zero manual DB migration / zero Atlas permission changes:** Deploy updated Web API and CLI in either order. Existing `gphotos_configs` docs missing `expires_at`, `token_version`, `last_fencing_token`, and `auth_status` default safely on read (`0`, `0`, `"ACTIVE"`, `null`) and auto-upgrade in place on the first natural `401` refresh. MongoDB auto-creates `photos_drive.distributed_locks` (with built-in unique `_id` index) on first use under the existing `readWrite` role.
- **Local INI files:** Both readers support canonical `read_write_token` and legacy `read_write_credentials_token` keys, normalize writes to `read_write_*` on first refresh via atomic `tmp` + `fsync` + `os.replace`/`fs.rename`, and create `.lock` directories automatically beside `config.ini`.

### CUJ 10: Future PostgreSQL / MySQL Expansion & Rotating Refresh Token Providers
- Adding PostgreSQL or MySQL only requires implementing `ConfigStore` + `DistributedLockStore` using the exact SQL in Section 7.2. Because mutual exclusion runs *before* `POST /token` and rotated `refresh_token` is persisted atomically, RFC 9700 providers (Dropbox, OneDrive, Box) work safely out of the box.

---

## 9. Verification Strategy & Zero-Breakage Checklist

1. **Web API (`apps/web-api`):** `pnpm test` (`100%` lines/statements/functions, `>=80%` branches), `pnpm lint` (ESLint + `eslint-plugin-security` + Prettier), `pnpm build` (`tsc`).
2. **CLI Client (`apps/cli-client`):** `uv run coverage run --source=photos_drive -m pytest tests/ && uv run coverage report -m`, `uv run mypy ./src ./tests`, `uv run flake8 ./src ./tests`, `uv run isort --check ./src ./tests`, `uv run black --check ./src ./tests`.
3. **Required New Automated Test Scenarios:**
   - **Intra-process storm:** 20 parallel Web API `getMediaItem()` calls & 8 parallel CLI `ThreadPoolExecutor` threads on expired token → **exact `POST /token` count == 1**.
   - **Cross-instance collision:** 2 independent `GPhotosClientsRepository` instances sharing one `mongodb-memory-server` / `mongomock` / temp INI file → **exact `POST /token` count == 1**, both converge on `v1` and rotated `refresh_token`.
   - **Secondary in-flight `401` guard:** Request B gets `401` on `v0` right after Request A commits `v1` → **0 extra OAuth calls**.
   - **CLI command serialization:** Second `acquire_cli_write_lock` blocks while first holds `cli_write` with heartbeat renewal, then acquires cleanly upon release (and recovers after 60s expiry on simulated crash); `config reauthorize` is never blocked.
   - **Crash & zombie fencing:** Holder A stalls past 30s; Holder B acquires `fencing_token = 2` and commits `AT-2`; Holder A's stale commit (`fencing_token = 1`) is rejected and `AT-2` remains intact.
   - **Permanent `400 invalid_grant` vs. transient `503` + `reauthorize` self-healing.**
   - **Legacy MongoDB doc upgrade + cross-language Python/Node INI file interop.**
   - **Auth isolation:** All existing Web API `/auth/v1/google*` and JWT middleware tests pass untouched.
