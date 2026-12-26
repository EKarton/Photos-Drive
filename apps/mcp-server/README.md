# Photos Drive MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that lets AI coding agents (**Google Antigravity**, **Claude Code**, and **OpenAI Codex**) browse and semantically search your Photos Drive library.

It supports **two deployment modes** from the same codebase:

1. **Local (`stdio`, default):** Auto-spawned by your AI client on demand with zero extra cloud infrastructure (CLIP embeddings run locally).
2. **Hosted (Streamable HTTP Resource Server):** Deploy once (Docker / Render / Cloud Run / Azure) with **zero secrets and zero state** — `apps/web-api` acts as the stateless OAuth 2.1 Authorization Server directly, and any user connects with a single HTTPS URL.

---

## How It Works

### Local Mode (`PHOTOS_DRIVE_MCP_TRANSPORT=stdio`, default)

```text
AI Agent (Antigravity / Claude Code / Codex)
  └─ stdio (JSON-RPC) ─▶ photos-drive-mcp (local)
                           • Runs CLIP text→embedding locally (Xenova/clip-vit-large-patch14)
                           • Authenticates via browser Google Sign-In (RFC 8252 loopback + PKCE S256)
                           • Keeps short-lived JWT strictly in memory (nothing written to disk)
                                 │
                                 ▼ HTTPS + Bearer JWT
                         Photos Drive Web API (cloud or localhost)
```

### Hosted Mode (`PHOTOS_DRIVE_MCP_TRANSPORT=http`)

Follows the official **MCP OAuth 2.1 / RFC 9728** Resource Server + Authorization Server split:

```text
AI Agent (Antigravity / Claude Code / Codex)
  ├─ 1. OAuth 2.1 (DCR + PKCE S256) ──────────▶ Photos Drive Web API (stateless AS)
  │     /.well-known/oauth-authorization-server   • Google Sign-In + allow-list check
  │     /auth/v1/oauth/{register,authorize,token} • Mints short-lived EdDSA MCP JWT
  │
  └─ 2. Streamable HTTP + Bearer JWT ─────────▶ photos-drive-mcp (stateless RS)
        /.well-known/oauth-protected-resource/mcp • Holds ZERO secrets and ZERO state
        /mcp, /health                             • Verifies JWT with public key only
                                                  • Runs CLIP text→embedding & calls Web API
```

### Security Model

- **Zero secrets & zero state in hosted `apps/mcp-server`:** MongoDB credentials, Google OAuth secrets, and the Ed25519 JWT signing private key remain exclusively inside `apps/web-api`. Hosted `apps/mcp-server` only needs the non-secret Ed25519 **public** key (`PHOTOS_DRIVE_JWT_PUBLIC_KEY`).
- **100% stateless across replicas:** Both `apps/web-api` (signed EdDSA `client_id` + login state + 60s PKCE exchange codes) and hosted `apps/mcp-server` (stateless `StreamableHTTPServerTransport` + per-request Bearer JWT verification) require no Redis, database, or sticky sessions.
- **Single-use, short-lived sessions (no refresh tokens):** Access JWTs expire automatically (default 1 hour) and are scoped to `aud: Photos-Drive-Mcp` (isolated from `Photos-Drive-WebUI`).
- **Safe image redirects:** `get_photo_image` handles redirects manually so your Photos Drive Bearer JWT is never forwarded to third-party image hosts.

---

## Option A: Run Locally (`stdio`)

### 1. Enable Unified OAuth 2.1 Login on `apps/web-api`

1. In your **Google Cloud Console** OAuth 2.0 Web Client, add one authorized redirect URI:
   - Production: `https://<your-web-api-host>/auth/v1/oauth/google/callback`
   - Local dev: `http://localhost:3000/auth/v1/oauth/google/callback`
2. Set the matching environment variable on `apps/web-api`:
   ```env
   OAUTH_GOOGLE_CALLBACK_URI="https://<your-web-api-host>/auth/v1/oauth/google/callback"
   # Optional (default: 3600 seconds = 1 hour)
   CLI_ACCESS_TOKEN_TTL_SECONDS="3600"
   ```

### 2. Build the MCP Server

Requires **Node.js >= 20** (Node 24 recommended) and `pnpm`.

```bash
cd apps/mcp-server
pnpm install
pnpm build
```

### 3. Connect to Your AI Agent

#### Google Antigravity (Plugin)

Copy or symlink `apps/mcp-server/antigravity-plugin` to `~/.gemini/config/plugins/photos-drive` (and update `args` in `mcp_config.json` to point at your built `apps/mcp-server/dist/index.js` path, or `npx -y photos-drive-mcp` once published).

Then open **Plugins → Photos Drive** in Antigravity, enter your `PHOTOS_DRIVE_API_URL`, and enable the plugin.

#### Claude Code

```bash
claude mcp add photos-drive --scope user \
  -e PHOTOS_DRIVE_API_URL=https://<your-web-api-host> \
  -- node /absolute/path/to/apps/mcp-server/dist/index.js
```

#### OpenAI Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.photos-drive]
command = "node"
args = ["/absolute/path/to/apps/mcp-server/dist/index.js"]
env = { PHOTOS_DRIVE_API_URL = "https://<your-web-api-host>" }
tool_timeout_sec = 60
```

---

## Option B: Host Remotely (Streamable HTTP + OAuth 2.1)

### 1. Enable Unified OAuth 2.1 on `apps/web-api`

Setting `OAUTH_GOOGLE_CALLBACK_URI` (or legacy `CLI_LOGIN_GOOGLE_CALLBACK_URI`) on `apps/web-api` automatically enables the stateless OAuth 2.1 Authorization Server endpoints (`/.well-known/oauth-authorization-server` and `/auth/v1/oauth/{register,authorize,token}`) using the same Google Cloud Console callback URI:

```env
OAUTH_GOOGLE_CALLBACK_URI="https://<your-web-api-host>/auth/v1/oauth/google/callback"
# Optional: restrict non-loopback HTTPS client redirect URIs to specific origins
# CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS="https://claude.ai,https://chatgpt.com"
```

### 2. Run the Hosted MCP Container

Budget at least **1 GB RAM** for the container so the ONNX CLIP text encoder stays warm in memory, and optionally mount a persistent volume at `/app/.cache/photos-drive/models` to avoid re-downloading the model on restarts.

```bash
docker build -t photos-drive-mcp ./apps/mcp-server

docker run --rm -p 3001:3001 \
  -e PHOTOS_DRIVE_API_URL="https://<your-web-api-host>" \
  -e PHOTOS_DRIVE_MCP_PUBLIC_URL="https://<your-mcp-host>" \
  -e PHOTOS_DRIVE_JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----" \
  photos-drive-mcp
```

> `PHOTOS_DRIVE_JWT_PUBLIC_KEY` is the non-secret Ed25519 **public** key matching `ACCESS_TOKEN_JWT_PUBLIC_KEY` on `apps/web-api`. Never put the private key on the MCP server.

Health check endpoint: `GET https://<your-mcp-host>/health` → `200 {"status":"ok"}`.

### 3. Connect Any MCP Client to the Hosted URL

Users only need the hosted MCP endpoint URL (`https://<your-mcp-host>/mcp`). When they first connect, their client discovers `/.well-known/oauth-protected-resource/mcp`, authenticates directly against `apps/web-api`, and attaches the Bearer JWT automatically:

#### Claude Code

```bash
claude mcp add --transport http photos-drive https://<your-mcp-host>/mcp
```

#### OpenAI Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.photos-drive]
url = "https://<your-mcp-host>/mcp"
```

#### Google Antigravity

Add a remote Streamable HTTP MCP server pointing to `https://<your-mcp-host>/mcp` (no local command or Node.js installation needed).

---

## Available Tools

| Tool                    | Local (`stdio`) | Hosted (`http`) | Description                                                               |
| :---------------------- | :-------------: | :-------------: | :------------------------------------------------------------------------ |
| `sign_in`               |       Yes       |      No\*       | Starts non-blocking browser Google Sign-In and returns the authorize URL. |
| `auth_status`           |       Yes       |       Yes       | Shows whether you are signed in and time remaining until auto sign-out.   |
| `sign_out`              |       Yes       |      No\*       | Immediately clears the in-memory session and cancels any pending login.   |
| `list_albums`           |       Yes       |       Yes       | Lists albums (pass `parentAlbumId: "root"` for top-level albums).         |
| `get_album_details`     |       Yes       |       Yes       | Fetches album details and item/sub-album counts.                          |
| `search_photos`         |       Yes       |       Yes       | Structured search by album (recursive), date range, and GPS radius.       |
| `search_photos_by_text` |       Yes       |       Yes       | Semantic AI search using `Xenova/clip-vit-large-patch14` text embeddings. |
| `get_photo_details`     |       Yes       |       Yes       | Fetches metadata for a single photo/video.                                |
| `get_photo_image`       |       Yes       |       Yes       | Downloads a resized photo image (`image` content block) for inspection.   |

\* In hosted HTTP mode, sign-in and session management are handled natively by the MCP client via OAuth 2.1 against `apps/web-api`.

## Environment Variables

### Shared

| Variable                       | Required | Default                         | Description                                                         |
| :----------------------------- | :------- | :------------------------------ | :------------------------------------------------------------------ |
| `PHOTOS_DRIVE_API_URL`         | Yes      | —                               | Web API base URL (`https://`, or `http://` for localhost only).     |
| `PHOTOS_DRIVE_MCP_TRANSPORT`   | No       | `stdio`                         | Transport mode: `stdio` (local) or `http` (hosted Streamable HTTP). |
| `PHOTOS_DRIVE_MODEL_CACHE_DIR` | No       | `~/.cache/photos-drive/models`  | Cache directory for the CLIP ONNX model.                            |
| `PHOTOS_DRIVE_CLIP_MODEL`      | No       | `Xenova/clip-vit-large-patch14` | HuggingFace CLIP text model (must match stored image embeddings).   |
| `PHOTOS_DRIVE_CLIP_DTYPE`      | No       | `fp32`                          | ONNX dtype (`fp32`, `fp16`, `q8`, `int8`, `uint8`, `q4`).           |

### Local (`stdio`) Mode Only

| Variable                    | Required | Default | Description                                                           |
| :-------------------------- | :------- | :------ | :-------------------------------------------------------------------- |
| `PHOTOS_DRIVE_OPEN_BROWSER` | No       | `true`  | Set to `false` to print sign-in links without auto-opening a browser. |

### Hosted (`http`) Mode Only

| Variable                           | Required | Default                  | Description                                                                           |
| :--------------------------------- | :------- | :----------------------- | :------------------------------------------------------------------------------------ |
| `PHOTOS_DRIVE_MCP_PUBLIC_URL`      | Yes      | —                        | Public HTTPS URL of this server (e.g. `https://mcp.photos-drive.example.com`).        |
| `PHOTOS_DRIVE_JWT_PUBLIC_KEY`      | Yes      | —                        | Ed25519 SPKI PEM public key matching `ACCESS_TOKEN_JWT_PUBLIC_KEY` on `apps/web-api`. |
| `PORT`                             | No       | `3001`                   | Port to bind the HTTP server on.                                                      |
| `PHOTOS_DRIVE_MCP_HOST`            | No       | `127.0.0.1`              | Bind address (`0.0.0.0` in Docker / cloud).                                           |
| `PHOTOS_DRIVE_TRUST_PROXY_HOPS`    | No       | `1`                      | Reverse proxy hops to trust behind a proxy.                                           |
| `PHOTOS_DRIVE_MCP_ALLOWED_HOSTS`   | No       | Hostname of `PUBLIC_URL` | Comma-separated Host header allowlist for DNS rebinding protection.                   |
| `PHOTOS_DRIVE_MCP_ALLOWED_ORIGINS` | No       | `PUBLIC_URL` origin      | Optional comma-separated `https://` browser CORS origins for `/mcp`.                  |

## Development

```bash
pnpm lint
pnpm test
pnpm build
```
