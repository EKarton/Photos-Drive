# Photos Drive MCP Server

A local [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that lets AI coding agents (**Google Antigravity**, **Claude Code**, and **OpenAI Codex**) browse and semantically search your Photos Drive library.

## How It Works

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

### Security Model

- **Zero credentials written to disk:** The short-lived access JWT (default 1 hour) stays in memory only. Closing your agent or letting the token expire automatically signs you out.
- **Stateless PKCE (`S256`) + IPv4 loopback (`127.0.0.1`):** Even if another local process intercepts the callback redirect, it cannot redeem the 60-second exchange code without the in-memory `code_verifier`.
- **No vault secrets on your laptop:** MongoDB and Google Photos credentials remain inside `apps/web-api`.
- **Safe image redirects:** `get_photo_image` handles redirects manually so your Photos Drive Bearer JWT is never forwarded to third-party image hosts.

---

## 1. Enable CLI / MCP Login on `apps/web-api`

1. In your **Google Cloud Console** OAuth 2.0 Web Client, add one authorized redirect URI:
   - Production: `https://<your-web-api-host>/auth/v1/cli/google/callback`
   - Local dev: `http://localhost:3000/auth/v1/cli/google/callback`
2. Set the matching environment variable on `apps/web-api`:
   ```env
   CLI_LOGIN_GOOGLE_CALLBACK_URI="https://<your-web-api-host>/auth/v1/cli/google/callback"
   # Optional (default: 3600 seconds = 1 hour)
   CLI_ACCESS_TOKEN_TTL_SECONDS="3600"
   ```

---

## 2. Build the MCP Server

Requires **Node.js >= 20** (Node 24 recommended) and `pnpm`.

```bash
cd apps/mcp-server
pnpm install
pnpm build
```

---

## 3. Connect to Your AI Agent

### Google Antigravity (Plugin)

Copy or symlink `apps/mcp-server/antigravity-plugin` to `~/.gemini/config/plugins/photos-drive` (and update `args` in `mcp_config.json` to point at your built `apps/mcp-server/dist/index.js` path, or `npx -y photos-drive-mcp` once published).

Then open **Plugins → Photos Drive** in Antigravity, enter your `PHOTOS_DRIVE_API_URL`, and enable the plugin.

### Claude Code

```bash
claude mcp add photos-drive --scope user \
  -e PHOTOS_DRIVE_API_URL=https://<your-web-api-host> \
  -- node /absolute/path/to/apps/mcp-server/dist/index.js
```

### OpenAI Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.photos-drive]
command = "node"
args = ["/absolute/path/to/apps/mcp-server/dist/index.js"]
env = { PHOTOS_DRIVE_API_URL = "https://<your-web-api-host>" }
tool_timeout_sec = 60
```

---

## Available Tools

| Tool                    | Description                                                                     |
| :---------------------- | :------------------------------------------------------------------------------ |
| `sign_in`               | Starts non-blocking browser Google Sign-In and returns the authorize URL.       |
| `auth_status`           | Shows whether you are signed in and time remaining until auto sign-out.         |
| `sign_out`              | Immediately clears the in-memory session and cancels any pending login.         |
| `list_albums`           | Lists albums (pass `parentAlbumId: "root"` for top-level albums).               |
| `get_album_details`     | Fetches album details and item/sub-album counts.                                |
| `search_photos`         | Structured search by album (recursive), date range, and GPS radius.             |
| `search_photos_by_text` | Semantic AI search using local `Xenova/clip-vit-large-patch14` text embeddings. |
| `get_photo_details`     | Fetches metadata for a single photo/video.                                      |
| `get_photo_image`       | Downloads a resized photo image (`image` content block) for visual inspection.  |

## Environment Variables

| Variable                       | Required | Default                         | Description                                                           |
| :----------------------------- | :------- | :------------------------------ | :-------------------------------------------------------------------- |
| `PHOTOS_DRIVE_API_URL`         | Yes      | —                               | Web API base URL (`https://`, or `http://` for localhost only).       |
| `PHOTOS_DRIVE_MODEL_CACHE_DIR` | No       | `~/.cache/photos-drive/models`  | Shared cache directory for the local CLIP ONNX model.                 |
| `PHOTOS_DRIVE_CLIP_MODEL`      | No       | `Xenova/clip-vit-large-patch14` | HuggingFace CLIP text model (must match stored image embeddings).     |
| `PHOTOS_DRIVE_CLIP_DTYPE`      | No       | `fp32`                          | ONNX dtype (`fp32`, `fp16`, `q8`, `int8`, `uint8`, `q4`).             |
| `PHOTOS_DRIVE_OPEN_BROWSER`    | No       | `true`                          | Set to `false` to print sign-in links without auto-opening a browser. |

## Development

```bash
pnpm lint
pnpm test
pnpm build
```
