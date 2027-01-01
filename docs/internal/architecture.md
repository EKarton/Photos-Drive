# Architecture Overview

Photos Drive splits **metadata** from **photo blobs**:

- **MongoDB** holds all album trees, photo metadata, H3 map cells, and CLIP search embeddings (sharded across one or more databases).
- **Google Photos & Cloudinary** act strictly as unionized blob storage for the actual photo and video files.

Four apps work on top of this shared data layer: a Python CLI for syncing, a Node Web API for reading and auth, an Angular Web UI for browsing, and an MCP server for AI agents.

```mermaid
flowchart TB
    CLI["CLI Client<br/>Python / Typer"]
    UI["Web UI<br/>Angular SPA"]
    MCP["MCP Server<br/>stdio or HTTP"]
    API["Web API<br/>Node / Express"]

    Config[("Config Store<br/>MongoDB or INI")]
    Meta[("Metadata & Maps<br/>1+ MongoDB Shards")]
    Vec[("Vector Store<br/>1+ Atlas Shards")]
    Blob[("Blob Storage<br/>Google Photos & Cloudinary")]

    UI -->|"OAuth 2.1 + JWT"| API
    MCP -->|"OAuth 2.1 + JWT"| API

    API -->|"Read-only"| Meta
    API -->|"Vector search"| Vec
    API <-->|"Config & token refresh"| Config
    API -->|"Signed media URLs"| Blob

    CLI <-->|"Read / Write"| Meta
    CLI <-->|"Read / Write"| Vec
    CLI <-->|"Config & locks"| Config
    CLI -->|"Upload / Clean"| Blob
```

---

## Applications

| App | Role | Core Stack | Deployment |
|---|---|---|---|
| **[CLI Client](../../apps/cli-client/README.md)** (`apps/cli-client`) | Diffs and syncs local folders to MongoDB and photo blob storage (Google Photos, Cloudinary); builds H3 map cells and CLIP embeddings; runs DB maintenance. | Python 3.11–3.12, `uv`, Typer, PyMongo, `h3`, PyTorch / `transformers` (CLIP), ExifTool | Published to PyPI (`photos_drive`) |
| **[Web API](../../apps/web-api/README.md)** (`apps/web-api`) | Fans out read queries across all MongoDB shards, serves signed media URLs, and acts as the stateless OAuth 2.1 Authorization Server. | Node 24, `pnpm`, Express 5, TypeScript, Zod 4, `jose`, MongoDB v8, `h3-js`, OpenTelemetry | Docker (`ekarton/photos-drive-webapi`) on Azure & Render |
| **[Web UI](../../apps/web-ui/README.md)** (`apps/web-ui`) | Browse albums, filterable photo grid, Mapbox GL heatmap/clusters, media viewer, and an AI chat assistant. | Angular 22 (Signals), NgRx, Tailwind v4 + DaisyUI v5, Mapbox GL + Supercluster, Web Worker CLIP, LangGraph + Gemini | Netlify |
| **[MCP Server](../../apps/mcp-server/README.md)** (`apps/mcp-server`) | Lets AI agents (Antigravity, Claude Code, Codex) browse and semantically search photos. Runs locally (`stdio`) or hosted (`http`). | Node >= 20, `pnpm`, TypeScript, `@modelcontextprotocol/sdk`, Express 5, `jose`, `@huggingface/transformers` | Local npm/CLI or Docker |

---

## Data Stores

Every MongoDB store uses the database name `photos_drive`. See [Database Schemas & Indexing](./database_schema.md) for exact schemas and indexes.

### 1. Config Store (Single Database or Local INI File)
The registry for the whole system. It is never exposed to the Web UI or end users.
- `root_album` — points to the root album's `(client_id, object_id)`.
- `mongodb_configs` — connection strings for each metadata/maps shard (`read_only` for Web API, `read_write` for CLI).
- `gphotos_configs` — OAuth2 tokens and refresh-coordination metadata for each Google Photos account.
- `cloudinary_configs` — Cloud Name, API Key, API Secret, and reserved credit buffer for each Cloudinary account.
- `vector_store_configs` — connection strings for each MongoDB Atlas vector store shard.
- `distributed_locks` — shared lease locks (`token_refresh:<id>` and `cli_write`).

### 2. Metadata & Maps Store (1+ Sharded MongoDB Databases)
Registered in `mongodb_configs`. Each shard holds:
- `albums` — nested folder/album hierarchy.
- `media_items` — photo/video metadata, xxHash digest, GPS point, and remote storage account reference (`clientId:remoteId`).
- `map_cells` — precomputed H3 cells (resolutions 0–15) for the map heatmap.

> **Important:** Child albums, media items, and map cells can live on *different* shards from their parent album. Always fan out queries across every configured shard (`DistributedAlbumsStore`, `DistributedMediaItemsStore`, `MapCellsRepositoryImpl`, and the CLI `Union*Repository` classes).

### 3. Vector Store (1+ Sharded MongoDB Atlas Databases)
Registered in `vector_store_configs`. Each shard holds:
- `media_item_embeddings` — 768-dimensional L2-normalized CLIP vectors (`openai/clip-vit-large-patch14`), queried via MongoDB Atlas Vector Search (`vector_index`).
- Both Web UI (in a Web Worker) and MCP Server generate matching query embeddings using `Xenova/clip-vit-large-patch14`.

### 4. Photo Blob Storage (Google Photos & Cloudinary Accounts)
- The CLI federates provider-specific repositories (`GPhotosStorageRepository`, `CloudinaryStorageRepository`) under `UnionStorageRepository`, load-balancing uploads across accounts based on remaining usable quota.
- Cloudinary assets are compressed client-side and uploaded with `type=authenticated` so they are never publicly discoverable.
- The Web API fetches temporary signed Google Photos `baseUrl` links or generates locally signed 32-character SHA-256 Cloudinary `authenticated` delivery URLs on demand without proxying raw bytes.
- See [Integrating New Photo Storage Substrates](./storage_providers.md) for adding other storage providers.

---

## Web API Routes

| Area | Endpoints |
|---|---|
| **Health** | `GET /api/v1/health` |
| **OAuth 2.1 & Session** | `GET /.well-known/oauth-authorization-server`, `POST /auth/v1/oauth/register`, `GET /auth/v1/oauth/authorize`, `GET /auth/v1/oauth/google/callback`, `POST /auth/v1/oauth/token`, `GET /api/v1/auth/me` |
| **Albums** | `GET /api/v1/albums`, `GET /api/v1/albums/:albumId` |
| **Media Items** | `GET /api/v1/media-items/search`, `GET /api/v1/media-items/sample`, `POST /api/v1/media-items/bulk-get`, `POST /api/v1/media-items/vector-search`, `GET /api/v1/media-items/:id`, `GET /api/v1/media-items/:id/image` |
| **Heatmap** | `GET /api/v1/maps/heatmap` |
| **Storage** | `GET /api/v1/storage/media-items/:storageMediaItemId`, `GET /api/v1/storage/gphotos/media-items/:gMediaItemId` (legacy) |

---

## Auth, Security & Runtime Notes

Photos Drive separates **user login** from **storage account auth** so a broken storage token can never sign a user out:

- **User Login (Unified Stateless OAuth 2.1 on Web API):**
  - Web API handles Google Sign-In and mints short-lived EdDSA JWTs (no session DB or Redis needed).
  - Supports three clients:
    - **Web UI** (`photos-drive-web-ui`) → `aud: Photos-Drive-WebUI` (only this audience receives `mapboxApiToken` from `/api/v1/auth/me`).
    - **Local stdio MCP / CLI** (`photos-drive-cli`) → RFC 8252 loopback callback (`127.0.0.1`), `aud: Photos-Drive-Mcp`.
    - **Hosted MCP** (stateless dynamic client registration) → `aud: Photos-Drive-Mcp`, optionally restricted by `CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS`.
  - **Authorization:** Checks the signed-in Google user ID (`sub`) against `ACCESS_TOKEN_ALLOWED_SUBJECT` (`*` or a single Google subject ID).
  - **Hosted MCP isolation:** Holds zero secrets and zero state—only the Ed25519 *public* key (`PHOTOS_DRIVE_JWT_PUBLIC_KEY`)—and strips `Authorization` headers on image redirects.
- **Storage Account Auth (Google Photos & Cloudinary):**
  - For Google Photos, CLI and Web API coordinate token refreshes using `DistributedLockStore` + `TokenRefreshCoordinator` (see [Token Refresh Concurrency](./token_refresh_concurrency.md)).
  - For Cloudinary, CLI authenticates uploads/Admin API calls with SHA-256 signatures and API key/secret, while Web API signs `authenticated` delivery URLs locally with SHA-256 (`long_url_signature`).
  - Web API maps upstream Google `401`/`403` to `502` and `ReauthRequiredError`/`TokenRefreshTimeoutError` to `503`.
- **Web API Runtime & Observability:**
  - Runs via Node `cluster` (`NUM_FORKS`, defaults to `1`), bounded MongoDB pools (`maxPoolSize: 10`, eager startup connect), `helmet()`, gzip compression (`level: 1`, `threshold: 2048`), global + per-route rate limits, `AbortController` request cancellation, Pino logging, and OpenTelemetry (`src/instrumentation.ts`).

---

## CI/CD

Everything runs in one path-filtered GitHub Actions workflow (`.github/workflows/ci-cd.yaml`) gated by the `CI Gate` job — see [CI/CD Structure](./ci_cd.md) for the full pipeline diagram, secrets, and Dependabot configuration.
