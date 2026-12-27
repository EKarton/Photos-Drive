# Token Refresh Concurrency & Distributed Locking

Both the Python CLI (`apps/cli-client`) and Node.js Web API (`apps/web-api`) share the same Google Photos OAuth2 credentials stored in the Config Store. Without coordination, parallel requests or simultaneous CLI runs collide on token refreshes, overwrite each other's credentials, or trigger token-family revocation on providers with Rotating Refresh Tokens (RFC 9700).

This doc explains the **two primitives** Photos Drive uses to keep storage credentials and CLI mutations safe across processes, workers, and replicas:

1. **`DistributedLockStore`** — lease-based locks with forever-monotonic fencing tokens (`token_refresh:<accountId>` and `cli_write`).
2. **`TokenRefreshCoordinator`** — a 3-layer refresh protocol (in-process singleflight + distributed lock + versioned pull).

---

## 1. Core Architecture

### Two Isolated Auth Domains

User sign-in and storage account OAuth are completely separate. A broken Google Photos refresh token never signs a user out of Web UI or MCP.

```mermaid
flowchart LR
    subgraph UserAuth["Domain A: User Login (Untouched by Storage Errors)"]
        Client["Web UI / MCP"] -->|"OAuth 2.1 PKCE"| Auth["Web API Auth<br/>/auth/v1/oauth/*"]
        Auth -->|"EdDSA JWT"| Client
    end

    subgraph StorageAuth["Domain B: Storage OAuth & CLI Locking"]
        WebAPI["Web API Workers"] --> CoordTS["TS TokenRefreshCoordinator"]
        CLI["CLI Commands"] --> CliLock["cli_write Lock"] --> CoordPY["Py TokenRefreshCoordinator"]
        CoordTS & CoordPY <--> Locks[("distributed_locks<br/>or .lock dirs")]
        CoordTS & CoordPY <--> Creds[("gphotos_configs<br/>or config.ini")]
        CoordTS & CoordPY -->|"Single lease holder only"| OAuth["OAuth /token"]
    end
```

### Three-Layer Refresh Defense

1. **Layer 1 — In-Process Singleflight:** Collapses concurrent threads (`threading.RLock` in Python) or parallel HTTP requests (per-account `Promise` map in Node) into at most **one** refresh contender per process.
2. **Layer 2 — Distributed Lock (`token_refresh:<accountId>`):** Lease-based lock (`30s` TTL) with a monotonic `fencing_token` backed by MongoDB server time (or atomic `mkdir` dirs for local INI files). Guarantees at most **one** process calls `POST /token`.
3. **Layer 3 — Versioned Pull + Fenced Commit:** Every credential write checks `token_version == expected` **and** `last_fencing_token < fencing_token`, rejecting stale "zombie" writes after pauses or laptop sleep.

---

## 2. How Versioned Pull Works (Zero Background Polling)

Processes never open DB change streams or run background polling loops (which don't work on free-tier hosts that scale to zero). Instead, each process checks `token_version` in the Config Store only on three events:

1. **Startup / Cold Wake:** Loads `gphotos_configs` once into memory.
2. **Proactive Expiry Window (`now >= expires_at - 5 min`, plus `0–60s` jitter):** A free in-memory clock check before each request. Once per hour, it reads the DB doc by `_id`:
   - If `db.token_version > local.token_version` → adopts the fresh token immediately (**0 lock acquisitions, 0 OAuth calls**).
   - Otherwise → runs the distributed refresh flow.
3. **Reactive `401` (or `REAUTH_REQUIRED` 5s cooldown):** Passes the exact `failedVersion` used by the failed request into `TokenRefreshCoordinator`. If another process already bumped `token_version`, it adopts and retries with **0 OAuth calls**.

### Typical 1-Hour Timeline

| Time | Event | DB Reads/Writes | OAuth Calls |
|---|---|---|---|
| `10:00` | CLI and Web API load `v5` (`expires_at = 11:00`). | 1 each | 0 |
| `10:00–10:55` | Thousands of gallery loads and uploads use cached `v5`. | **0** | **0** |
| `10:55` | CLI hits proactive window → acquires lock → refreshes → commits `v6` → releases lock. | 3 | **1** |
| `10:55:30` | Web API hits proactive window (or `401`) → reads DB → sees `v6 > v5` → adopts `v6`. | 1 | **0** |

---

## 3. Key Source Files

| Concern | `apps/cli-client` (Python) | `apps/web-api` (TypeScript) |
|---|---|---|
| **Lock interface** | `shared/core/locks/distributed_lock.py` | `services/core/locks/DistributedLockStore.ts` |
| **MongoDB lock** | `shared/core/locks/distributed_lock_from_mongodb.py` | `services/core/locks/DistributedLockFromMongoDb.ts` |
| **File lock** | `shared/core/locks/distributed_lock_from_file.py` | `services/core/locks/DistributedLockFromFile.ts` |
| **CLI write lock** | `shared/core/locks/cli_write_lock.py` | — |
| **Config stores** | `shared/core/config/config_from_mongodb.py`, `config_from_file.py` | `services/core/config/ConfigStoreFromMongoDb.ts`, `ConfigStoreFromFile.ts` |
| **Coordinator** | `shared/core/storage/gphotos/token_refresh_coordinator.py` | `services/core/storage/gphotos/TokenRefreshCoordinator.ts` |
| **Storage clients** | `shared/core/storage/gphotos/clients_repository.py`, `client.py` | `services/core/storage/gphotos/GPhotosClientsRepository.ts`, `GPhotosClient.ts` |
| **HTTP error mapping** | Raises `ReauthRequiredError` / `TokenRefreshTimeoutError` | Maps `ReauthRequiredError` & `TokenRefreshTimeoutError` → `503`; upstream Google `401`/`403` → `502` |

---

## 4. Protocols & Defaults

### Token Refresh Coordinator Constants

| Setting | Value | Why |
|---|---|---|
| Lock TTL | `30s` | Self-heals quickly if a worker is `SIGKILL`ed mid-refresh. |
| Lease headroom | `15s` | Aborts before calling `/token` if less than `15s` remain on the lease. |
| OAuth HTTP timeout | `10s` | Strictly smaller than remaining headroom. |
| Proactive margin | `5 min` + `0–60s` jitter | Spreads refreshes across workers before expiry. |
| Waiter poll backoff | `100ms → 500ms` (jittered) | Avoids hammering MongoDB or noisy OTel traces while waiting. |
| Max wait | `35s` | Covers one crashed `30s` lease + recovery, within 60s MCP tool timeouts. |
| `REAUTH_REQUIRED` recheck | `5s` | Lets live Web API workers auto-recover after `config reauthorize gphotos`. |

### Token Refresh State Machine

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: Account added (token_version=0)
    ACTIVE --> REFRESHING: Acquire token_refresh lock (fencing_token++)
    REFRESHING --> ACTIVE: Fenced commit (token_version++) + release
    REFRESHING --> ACTIVE: Transient 5xx/429/timeout -> release immediately
    REFRESHING --> ACTIVE: Worker crash -> 30s lease expires
    REFRESHING --> REAUTH_REQUIRED: Permanent 400 invalid_grant -> conditional mark + release
    REAUTH_REQUIRED --> ACTIVE: CLI config reauthorize gphotos (token_version++)
```

> **Stale `invalid_grant` guard:** Before marking `REAUTH_REQUIRED`, both coordinators conditionally update only if `token_version == expectedVersion` and re-read the DB. If another process rotated or reauthorized the token in the meantime, the newer `ACTIVE` credentials win.

### CLI Write Serialization (`cli_write`)

Mutating CLI commands (`sync`, `add`, `delete`, `clean`, `teardown`) wrap execution in `acquire_cli_write_lock`:
- **TTL `60s`, heartbeat every `20s`, poll every `2s`:** Prints the active holder (`command`, `pid`, `host`) while waiting; self-heals in `60s` after a crash; raises `CliWriteLockLostError` if heartbeat renewal fails.
- **Never blocks read-only or config commands:** `usage`, `config view`, `db dump`, `config init`, `config add`, and `config reauthorize` do not acquire `cli_write`, so you can always inspect state or reauthorize a revoked account during a running sync.
- **No deadlock with token refresh:** `cli_write` and `token_refresh:<accountId>` use distinct lock keys.

---

## 5. Atomic Lock & Commit Mechanics

### MongoDB (`photos_drive.distributed_locks` & `gphotos_configs`)

All operations use single-document atomicity and MongoDB server time (`db.command({ hello: 1 }).localTime`), so they work identically on standalone `mongod` and MongoDB Atlas M0 without replica-set transactions:

- **Acquire (steady state):** `findOneAndUpdate({ _id: key, expires_at: { $lte: serverNow } }, { $set: { owner, acquired_at, expires_at, metadata }, $inc: { fencing_token: 1 } })`.
- **Acquire (first time only):** `insertOne({ _id: key, fencing_token: 1, ... })`; duplicate key (`11000`) returns `null`.
- **Renew:** `updateOne({ _id: key, owner, fencing_token, expires_at: { $gt: serverNow } }, { $set: { expires_at: newExpiresAt } })`.
- **Release:** Sets `owner = null` and `expires_at = new Date(0)` (never deletes the doc, keeping `fencing_token` monotonic forever).
- **Fenced credential commit:** Matches `_id`, `token_version == expectedVersion` (or `$exists: false` when `0`), and `last_fencing_token < fencingToken` (or `$exists: false`), then updates credentials, sets `auth_status: "ACTIVE"`, sets `last_fencing_token`, and increments `token_version`.

### Local INI Files (`DistributedLockFromFile`)

- Creates `<config_path>.<sanitized_key>.lock` atomically via `mkdir` (shared between Python and Node.js).
- Tracks monotonic fencing counts in `<config_path>.<sanitized_key>.fencing` and lease info in `owner.json` (`{ owner, fencingToken, acquiredAt, expiresAt, metadata }` with ISO-8601 UTC strings).
- Recovers stale locks by atomically renaming the lock dir to `*.stale.<uuid>` before deleting it.
- INI writes acquire a short `ini_write` lock (`15s` TTL), re-read disk, mutate, write a temp file, `fsync`, and atomically swap (`os.replace` / `fs.promises.rename`).

### Future SQL Backend Parity (PostgreSQL / MySQL)
- **PostgreSQL:** Single-statement `INSERT ... ON CONFLICT (lock_key) DO UPDATE ... WHERE distributed_locks.expires_at <= CURRENT_TIMESTAMP RETURNING fencing_token, expires_at`.
- **MySQL 8.0+:** `UPDATE distributed_locks ... WHERE lock_key = ? AND expires_at <= CURRENT_TIMESTAMP(3)`, falling back to `INSERT IGNORE` when `ROW_COUNT() = 0`.
- **Fenced commit:** `UPDATE gphotos_configs SET ..., token_version = token_version + 1 WHERE id = ? AND token_version = ? AND last_fencing_token < ?`.

---

## 6. Key Scenarios

### Concurrent CLI + Multi-Worker Web API Refresh

```mermaid
sequenceDiagram
    participant CLI as CLI (Parallel Threads)
    participant W1 as Web API Worker 1
    participant W2 as Web API Worker 2
    participant Locks as distributed_locks
    participant Creds as gphotos_configs
    participant OAuth as OAuth /token

    Note over CLI,W2: All hold expired v5
    par Singleflight winners contend
        CLI->>Locks: tryAcquire(token_refresh:id)
        W1->>Locks: tryAcquire(token_refresh:id)
        W2->>Locks: tryAcquire(token_refresh:id)
    end
    Locks-->>CLI: Acquired (fencing=12)
    Locks-->>W1: null
    Locks-->>W2: null

    CLI->>Creds: Double-check still v5
    CLI->>OAuth: POST /token (timeout 10s)
    Note over W1,W2: Backoff-poll gphotos_configs
    OAuth-->>CLI: 200 OK (AT-2, RT-2)

    CLI->>Creds: Fenced commit (v5 -> v6, fencing=12)
    CLI->>Locks: Release (expires_at = epoch 0)

    W1->>Creds: Read v6 -> adopt AT-2
    W2->>Creds: Read v6 -> adopt AT-2
```

### Zombie Fencing After Crash or Pause

```mermaid
sequenceDiagram
    participant W1 as Worker 1 (Stalled)
    participant W2 as Worker 2 (Healthy)
    participant Locks as distributed_locks
    participant Creds as gphotos_configs

    W1->>Locks: Acquired (fencing=12, 30s TTL)
    Note over W1: Pauses >30s -> lease expires
    W2->>Locks: Acquired (fencing=13)
    W2->>Creds: Commit v6 (fencing=13) -> OK
    W2->>Locks: Release
    W1->>Creds: Late commit v5 (fencing=12) -> REJECTED
    W1->>Creds: Read v6 -> adopts W2's token
```

---

## 7. Invariants & Gotchas

- **Zero DB migration needed:** Legacy `gphotos_configs` docs without `expires_at`, `token_version`, `last_fencing_token`, or `auth_status` default safely on read and auto-upgrade on the first refresh.
- **Python `google-auth` naive-UTC expiry:** `Credentials.expiry` must be a **timezone-naive UTC `datetime`** (aware datetimes raise `TypeError` on comparison). Always convert at the store boundary (`_to_naive_utc` / `_to_aware_utc`).
- **Never forward upstream Google `401`/`403` to clients:** Web UI redirects to login on `401`, and MCP clears sessions on `401`/`403`. Storage routes must return `502` for upstream Google auth errors and `503` for `ReauthRequiredError` / `TokenRefreshTimeoutError`.
- **Per-request headers in CLI uploads:** `GPhotosMediaItemsClient` passes per-request `headers={...}` instead of mutating `self._session.headers` across threads.
- **Clean Web API shutdown:** `App.shutdown()` closes `vaultMongoClient` alongside metadata shard clients before `shutdownTelemetry()`.

---

## 8. Design Rationale (Why This Approach?)

- **Why a dedicated `distributed_locks` collection (ShedLock pattern) over inline leases or DB pessimistic locks?** One primitive handles both `token_refresh:<id>` and long-running `cli_write` locks, needs no long-held DB connections or transactions, and works identically on standalone MongoDB, Atlas M0, local INI files, and future SQL databases.
- **Why Versioned Pull over Change Streams / `LISTEN`/`NOTIFY`?** Zero persistent cursors on Atlas M0, works on standalone MongoDB and MySQL, and handles free-tier scale-to-zero cleanly with just 1 indexed read per worker per hour.
- **Grounded in:** RFC 9700 (OAuth 2.0 Security BCP), Martin Kleppmann's monotonic fencing tokens, ShedLock, Nango, rclone, and `golang.org/x/oauth2` singleflight.

---

## 9. Automated Tests

- **Web API** (`pnpm test`, backed by `mongodb-memory-server`):
  - `tests/services/core/locks/DistributedLockFromMongoDb.test.ts` & `DistributedLockFromFile.test.ts`
  - `tests/services/core/storage/gphotos/TokenRefreshCoordinator.test.ts`, `GPhotosClient.test.ts`, `GPhotosClientsRepository.test.ts`
  - `tests/e2e/multi_replica_token_refresh.e2e.test.ts`
- **CLI Client** (`uv run coverage run --source=photos_drive -m pytest`, backed by `testcontainers[mongodb]`):
  - `tests/shared/core/locks/test_distributed_lock_from_mongodb.py`, `test_distributed_lock_from_file.py`, `test_inmemory_distributed_lock.py`, `test_cli_write_lock.py`
  - `tests/shared/core/storage/gphotos/test_token_refresh_coordinator.py`
  - `tests/e2e/test_cli_command_locking_e2e.py`
