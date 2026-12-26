# Photos Drive MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that lets AI coding agents (**Google Antigravity**, **Claude Code**, and **OpenAI Codex**) browse and semantically search your Photos Drive library.

It supports **two deployment modes** from the same codebase:

1. **Local (`stdio`, default):** Runs automatically on each user's machine with zero extra cloud infrastructure (CLIP embeddings run locally).
2. **Hosted (Streamable HTTP + MCP OAuth 2.1):** Deploy once (Docker / Render / Cloud Run / Azure) so any user can connect with a single HTTPS URL and zero local Node.js or model setup.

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

```text
AI Agent (Antigravity / Claude Code / Codex)
  └─ Streamable HTTP + MCP OAuth 2.1 ─▶ photos-drive-mcp (cloud container)
                                          • Exposes /.well-known/oauth-protected-resource/mcp,
                                            /.well-known/oauth-authorization-server, /register,
                                            /authorize, /token, /oauth/callback, /mcp, /health
                                          • Holds NO Google secrets and NO JWT private key
                                            (verifies EdDSA JWTs with public key only)
                                          • Stateless per-request Bearer auth (no cross-user session state)
                                                │
                                                ▼ HTTPS + per-request Bearer JWT
                                        Photos Drive Web API
```

### Security Model

- **Zero vault or Google secrets in the MCP server:** MongoDB credentials, Google OAuth secrets, and the Ed25519 JWT signing private key remain exclusively inside `apps/web-api`.
- **Single-use, short-lived sessions (no refresh tokens):** Access JWTs expire automatically (default 1 hour). In local mode tokens stay strictly in memory; in hosted mode every `/mcp` HTTP request carries its own verified Bearer JWT with zero shared session state across users.
- **PKCE (`S256`) end-to-end:** Local mode uses RFC 8252 IPv4 loopback (`127.0.0.1`); hosted mode enforces PKCE between both the MCP client ↔ hosted MCP server and hosted MCP server ↔ Web API.
- **Safe image redirects:** `get_photo_image` handles redirects manually so your Photos Drive Bearer JWT is never forwarded to third-party image hosts.

---

## Option A: Run Locally (`stdio`)

### 1. Enable CLI / MCP Login on `apps/web-api`

1. In your **Google Cloud Console** OAuth 2.0 Web Client, add one authorized redirect URI:
   - Production: `https://<your-web-api-host>/auth/v1/cli/google/callback`
   - Local dev: `http://localhost:3000/auth/v1/cli/google/callback`
2. Set the matching environment variable on `apps/web-api`:
   ```env
   CLI_LOGIN_GOOGLE_CALLBACK_URI="https://<your-web-api-host>/auth/v1/cli/google/callback"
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

### 1. Allowlist Your Hosted MCP Callback on `apps/web-api`

In addition to `CLI_LOGIN_GOOGLE_CALLBACK_URI`, set `CLI_LOGIN_ALLOWED_REDIRECT_URIS` on `apps/web-api` to your hosted MCP server's `/oauth/callback` URL:

```env
CLI_LOGIN_GOOGLE_CALLBACK_URI="https://<your-web-api-host>/auth/v1/cli/google/callback"
CLI_LOGIN_ALLOWED_REDIRECT_URIS="https://<your-mcp-host>/oauth/callback"
```

### 2. Run the Hosted MCP Container

Budget at least **1 GB RAM** for the container so the ONNX CLIP text encoder stays warm in memory, and mount a persistent volume at `/app/.cache/photos-drive/models` (optional, avoids re-downloading the model on restarts).

```bash
docker build -t photos-drive-mcp ./apps/mcp-server

docker run --rm -p 3001:3001 \
  -e PHOTOS_DRIVE_API_URL="https://<your-web-api-host>" \
  -e PHOTOS_DRIVE_MCP_PUBLIC_URL="https://<your-mcp-host>" \
  -e PHOTOS_DRIVE_JWT_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----" \
  -e PHOTOS_DRIVE_MCP_OAUTH_SECRET="$(openssl rand -base64 32)" \
  photos-drive-mcp
```

> `PHOTOS_DRIVE_JWT_PUBLIC_KEY` is the non-secret Ed25519 **public** key matching `ACCESS_TOKEN_JWT_PUBLIC_KEY` on `apps/web-api`. Never put the private key on the MCP server.
>
> **Stateless scaling:** All OAuth handshake state (`client_id`, upstream `state`, and 60s auth codes) is carried in signed/encrypted JWS/JWE tokens derived from `PHOTOS_DRIVE_MCP_OAUTH_SECRET` — no Redis, database, or sticky sessions are required across restarts or replicas.

Health check endpoint: `GET https://<your-mcp-host>/health` → `200 {"status":"ok"}`.

### 3. Connect Any MCP Client to the Hosted URL

Users only need the hosted MCP endpoint URL (`https://<your-mcp-host>/mcp`). When they first connect, their client discovers OAuth metadata automatically and opens Google Sign-In in their browser:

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

\* In hosted HTTP mode, sign-in and session management are handled natively by the MCP client via OAuth 2.1.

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

| Variable                                    | Required | Default                   | Description                                                                             |
| :------------------------------------------ | :------- | :------------------------ | :-------------------------------------------------------------------------------------- |
| `PHOTOS_DRIVE_MCP_PUBLIC_URL`               | Yes      | —                         | Public HTTPS URL of this server (e.g. `https://mcp.photos-drive.example.com`).          |
| `PHOTOS_DRIVE_JWT_PUBLIC_KEY`               | Yes      | —                         | Ed25519 SPKI PEM public key matching `ACCESS_TOKEN_JWT_PUBLIC_KEY` on `apps/web-api`.   |
| `PHOTOS_DRIVE_MCP_OAUTH_SECRET`             | Yes      | —                         | Random secret (>= 32 chars, e.g. `openssl rand -base64 32`) for stateless OAuth tokens. |
| `PORT`                                      | No       | `3001`                    | Port to bind the HTTP server on.                                                        |
| `PHOTOS_DRIVE_MCP_HOST`                     | No       | `127.0.0.1`               | Bind address (`0.0.0.0` in Docker / cloud).                                             |
| `PHOTOS_DRIVE_TRUST_PROXY_HOPS`             | No       | `1`                       | Reverse proxy hops to trust for rate limiting.                                          |
| `PHOTOS_DRIVE_MCP_ALLOWED_HOSTS`            | No       | Hostname of `PUBLIC_URL`  | Comma-separated Host header allowlist for DNS rebinding protection.                     |
| `PHOTOS_DRIVE_MCP_ALLOWED_REDIRECT_ORIGINS` | No       | Any `https://` + loopback | Optional comma-separated `https://` origin allowlist for Dynamic Client Registration.   |

## Development

```bash
pnpm lint
pnpm test
pnpm build
```
