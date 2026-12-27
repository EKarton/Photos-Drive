# Architecture Overview

Photos Drive is a monorepo composed of four applications backed by a sharded MongoDB metadata/maps/vector layer and unionized external photo blob storage (currently Google Photos).

```mermaid
flowchart TB
    subgraph Clients["Clients"]
        CLI["CLI Client (Python / Typer)"]
        UI["Web UI (Angular 22 SPA)"]
        MCP["MCP Server (Node / stdio or HTTP)"]
    end

    subgraph Backend["Backend"]
        API["Web API (Node 24 / Express 5)"]
    end

    subgraph DataStores["Data Stores"]
        Config["Config Store (MongoDB or INI)<br/>root_album, mongodb_configs, gphotos_configs,<br/>vector_store_configs, distributed_locks"]
        Meta["Metadata & Maps Shards (1+ MongoDB DBs)<br/>albums, media_items, map_cells"]
        Vec["Vector Store Shards (1+ MongoDB Atlas DBs)<br/>media_item_embeddings (CLIP 768-dim)"]
        Blob["Photo Blob Storage (1+ Google Photos Accounts)"]
    end

    UI -->|"OAuth 2.1 PKCE + Bearer JWT"| API
    MCP -->|"OAuth 2.1 PKCE / RFC 9728 + Bearer JWT"| API

    API -->|"Read-only metadata / maps / vectors"| Meta
    API -->|"Vector search"| Vec
    API <-->|"Read config + coordinated token refresh"| Config
    API -->|"Fetch signed media URLs"| Blob

    CLI <-->|"Read/Write metadata & H3 map cells"| Meta
    CLI <-->|"Read/Write CLIP embeddings"| Vec
    CLI <-->|"Read/Write config + cli_write & token locks"| Config
    CLI -->|"Upload / clean / quota"| Blob
```

## Applications

1. **[CLI Client](../../apps/cli-client/README.md)** (`apps/cli-client`, PyPI package `photos_drive`)
   A Python (`>=3.11,<3.13`) library and `typer` CLI (`photos_drive_cli`) that diffs and syncs local photo folders to MongoDB and Google Photos, computes H3 spatial cells and CLIP image embeddings, and provides maintenance/config commands (`sync`, `add`, `delete`, `clean`, `teardown`, `usage`, `config`, `db`). Mutating commands serialize via a distributed `cli_write` lock.

2. **[Web API](../../apps/web-api/README.md)** (`apps/web-api`)
   A Node 24 / Express 5 / TypeScript REST API that fans out read queries across all configured MongoDB metadata, map-cell, and vector-store shards, serves Google Photos media URLs/redirects, and acts as the unified stateless OAuth 2.1 Authorization Server for all clients.

3. **[Web UI](../../apps/web-ui/README.md)** (`apps/web-ui`)
   An Angular 22 standalone SPA (NgRx Store & ComponentStore, Tailwind CSS v4 + DaisyUI v5) offering Albums, All Photos (grid + Mapbox GL heatmap/cluster map with folder/date/region filters), a Media Viewer, and an AI Chat view powered by in-browser CLIP text embeddings (Web Worker with WebGPU/WASM) and a LangGraph + Gemini agent.

4. **[MCP Server](../../apps/mcp-server/README.md)** (`apps/mcp-server`, package `photos-drive-mcp`)
   A Model Context Protocol server enabling AI agents (Google Antigravity, Claude Code, OpenAI Codex) to browse albums, run structured or semantic CLIP searches, and inspect resized photo previews. Supports two transports from the same codebase:
   - **Local (`stdio`, default):** Runs locally with an RFC 8252 loopback OAuth 2.1 flow and an in-memory JWT session.
   - **Hosted (`http`):** Runs as a stateless RFC 9728 OAuth 2.1 Resource Server (`POST /mcp`, `GET /.well-known/oauth-protected-resource/mcp`, `GET /health`) holding zero secrets and zero state (verifying Bearer JWTs with the Ed25519 public key only).

## Technology Stack

| Layer | Technologies |
|---|---|
| **CLI Client** | Python 3.11–3.12, `uv`, Typer, PyMongo, `google-auth`, `h3`, PyTorch / HuggingFace `transformers` (`openai/clip-vit-large-patch14`), Pillow / `pillow-heif`, OpenCV, ExifTool, xxHash, `testcontainers[mongodb]` |
| **Web API** | Node 24, `pnpm@9.6.0`, Express 5, TypeScript, Zod 4, `jose` (EdDSA JWTs), MongoDB driver v8 (`maxPoolSize: 10`, eager startup connect), `h3-js`, `@mapbox/tilebelt`, Pino, Helmet, Compression (`level: 1`, `threshold: 2048`), `express-rate-limit`, OpenTelemetry (`@opentelemetry/sdk-node`), Node `cluster` (`NUM_FORKS`, default `1`), Jest + `mongodb-memory-server` |
| **Web UI** | Angular 22 (standalone + Signals), NgRx Store & ComponentStore, Tailwind CSS v4 + `@tailwindcss/postcss` + DaisyUI v5 + `cally`, Mapbox GL v3 + Supercluster + `@mapbox/tilebelt`, `@huggingface/transformers` (`Xenova/clip-vit-large-patch14` in a Web Worker), `@langchain/langgraph` + `@langchain/google-genai`, Karma/Jasmine + Playwright visual regression |
| **MCP Server** | Node >= 20 (CI on Node 24), `pnpm@9.6.0`, TypeScript, `@modelcontextprotocol/sdk`, Express 5, `jose`, Zod 4, `@huggingface/transformers` (`Xenova/clip-vit-large-patch14`), Vitest |
| **Data & Storage** | MongoDB (Config, sharded Metadata & H3 `map_cells`), MongoDB Atlas Vector Search (`media_item_embeddings`), Google Photos (unionized photo/video blob storage) |

## Data Stores

Refer to [Database Schemas & Indexing](./database_schema.md) for full document schemas and index definitions. All MongoDB stores use the database name `photos_drive`.

### 1. Config Store

A single MongoDB database (or a local INI file) that registers all shards, storage accounts, the root album pointer, and distributed locks:

- **`root_album`**: Single document pointing to the root album's `(client_id, object_id)`.
- **`mongodb_configs`**: Read-only and read-write connection strings for each metadata/maps MongoDB shard.
- **`gphotos_configs`**: OAuth2 credentials, `expires_at`, `token_version`, `last_fencing_token`, and `auth_status` for each unionized Google Photos account.
- **`vector_store_configs`**: Read-only and read-write connection strings for each MongoDB Atlas vector store shard.
- **`distributed_locks`**: Lease-based distributed locks with monotonic fencing tokens shared by CLI processes and Web API workers (`token_refresh:<accountId>` and `cli_write`).

### 2. Metadata & Maps Store

One or more sharded MongoDB databases registered in `mongodb_configs`. Sub-albums, media items, and map cells can live on different shards from their parent album, so queries always fan out across all shards (e.g., `DistributedAlbumsStore`, `DistributedMediaItemsStore`, `MapCellsRepositoryImpl`, `UnionAlbumsRepository`, `UnionMediaItemsRepository`, `UnionMapCellsRepository`).

- **`albums`**: Nested album tree (`parent_album_id` uses `<clientId>:<objectId>`).
- **`media_items`**: Photo/video metadata, xxHash `file_hash`, dimensions, `date_taken`, `mime_type`, optional GeoJSON `location` (`2dsphere` index), optional `embedding_id`, and Google Photos blob references.
- **`map_cells`**: Precomputed H3 spatial index (resolutions `0`–`15`) storing `cell_id`, `album_id`, `media_item_id`, and `date_taken` for every geotagged media item (see [Heatmap Design & Implementation](./heatmap_doc.md)).

### 3. Vector Store

One or more sharded MongoDB Atlas databases registered in `vector_store_configs`.

- **`media_item_embeddings`**: Stores 768-dimensional L2-normalized CLIP `FLOAT32` binary vectors (`openai/clip-vit-large-patch14` / `Xenova/clip-vit-large-patch14`), `media_item_id`, and `date_taken`, indexed by an Atlas Vector Search index (`vector_index`, `dotProduct` similarity, `binary` quantization).

### 4. Photo Blob Storage

One or more Google Photos accounts unionized behind `GPhotosClientsRepository`. The CLI balances uploads across accounts by available storage quota (`DiffsAssigner`); the Web API fetches temporary signed `baseUrl` links on demand without proxying raw media bytes. See [Integrating New Photo Storage Substrates](./storage_providers.md) for adding additional storage providers.

## Web API Surface

| Domain | Endpoints |
|---|---|
| **Health** | `GET /api/v1/health` |
| **OAuth 2.1 & Session** | `GET /.well-known/oauth-authorization-server`, `POST /auth/v1/oauth/register`, `GET /auth/v1/oauth/authorize`, `GET /auth/v1/oauth/google/callback`, `POST /auth/v1/oauth/token`, `GET /api/v1/auth/me` |
| **Albums** | `GET /api/v1/albums`, `GET /api/v1/albums/:albumId` |
| **Media Items** | `GET /api/v1/media-items/search`, `GET /api/v1/media-items/sample`, `POST /api/v1/media-items/bulk-get`, `POST /api/v1/media-items/vector-search`, `GET /api/v1/media-items/:id`, `GET /api/v1/media-items/:id/image` |
| **Heatmap** | `GET /api/v1/maps/heatmap` |
| **Storage** | `GET /api/v1/storage/gphotos/media-items/:gMediaItemId` |

## Security, Auth & Observability

Photos Drive keeps user login auth and storage account auth completely isolated:

- **User Login Auth (Domain A — Unified Stateless OAuth 2.1 Authorization Server):**
  - `apps/web-api` implements RFC 8414 discovery, RFC 7591 stateless Dynamic Client Registration (EdDSA-signed `client_id` JWTs), and PKCE `S256` authorization code exchange backed by Google Sign-In (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`).
  - Serves three client classes:
    - Web UI (`client_id = photos-drive-web-ui`, mints `aud: Photos-Drive-WebUI` EdDSA JWTs; `/api/v1/auth/me` includes `mapboxApiToken` only for this audience).
    - Local stdio MCP / CLI (`client_id = photos-drive-cli`, RFC 8252 loopback redirect `http://127.0.0.1:<port>/callback`, mints `aud: Photos-Drive-Mcp` JWTs).
    - Hosted MCP clients (dynamic registered `client_id`, mints `aud: Photos-Drive-Mcp` JWTs; optionally restricted by `CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS`).
  - Access control checks the Google user subject (`sub`) against `ACCESS_TOKEN_ALLOWED_SUBJECT` (`*` or a specific Google user ID).
  - Hosted `apps/mcp-server` verifies incoming Bearer JWTs using only `PHOTOS_DRIVE_JWT_PUBLIC_KEY` (zero secrets, zero DB access) and strips `Authorization` headers when following image redirects.
- **Storage Account Auth (Domain B):**
  - The Config Store is never exposed to end users or the Web UI. Web API connects to metadata and vector shards with read-only connection strings, and coordinates Google Photos OAuth2 token refreshes with the CLI via `DistributedLockStore` + `TokenRefreshCoordinator` (see [OAuth2 Token Refresh Concurrency & Distributed Locking](./token_refresh_concurrency.md)).
  - Upstream Google Photos `401`/`403` errors are mapped to `502 Bad Gateway` and `ReauthRequiredError` / `TokenRefreshTimeoutError` to `503 Service Unavailable`, ensuring storage credential failures never sign out Web UI or MCP sessions.
- **API Hardening & Telemetry:**
  - `apps/web-api` applies `helmet()`, CORS, global IP rate limiting (`1500` req / 15 min) plus per-route rate limits, Zod validation on all inputs, `AbortController` propagation on client disconnect, structured Pino HTTP logging, and OpenTelemetry instrumentation (`src/instrumentation.ts` initialized in worker processes before Express/MongoDB/Pino).

## CI/CD

All four apps are built, linted, tested, and deployed through a single path-filtered GitHub Actions workflow (`.github/workflows/ci-cd.yaml`) gated by the `CI Gate` job:

- **`apps/cli-client`**: `mypy`, `flake8`, `isort`, `black`, `pytest` + coverage (`fail_under = 50`), strict PyPI version-bump verification, and automatic publish to PyPI on push to `main`.
- **`apps/web-api`**: ESLint (`eslint-plugin-security`) + Prettier, Jest (`100%` lines/statements/functions, `80%` branches), Docker image build/push (`ekarton/photos-drive-webapi`), and deployment to Render (test & prod) and Azure Web Apps (prod).
- **`apps/web-ui`**: Angular lint + Stylelint + Prettier, Karma/Jasmine (`100%` coverage on TS), production build, containerized Playwright visual regression tests, and Netlify deployments (test & prod).
- **`apps/mcp-server`**: `tsc --noEmit` + ESLint + Prettier, Vitest + coverage, TypeScript build, and Docker image build validation.
