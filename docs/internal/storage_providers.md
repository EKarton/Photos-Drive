# Integrating New Photo Storage Substrates

Photos Drive keeps all metadata, album structure, H3 map cells, and CLIP embeddings in MongoDB. External storage accounts (currently Google Photos) act strictly as **unionized blob stores**.

This guide covers what a new storage provider must support and the checklist to wire it into the monorepo.

---

## 1. Minimum Provider Requirements

1. **Headless / Long-Lived Auth**
   API key, service account, or OAuth 2.0 with offline `refresh_token`. Rotating refresh tokens (RFC 9700) are already supported via `DistributedLockStore` and `TokenRefreshCoordinator` (see [Token Refresh Concurrency](./token_refresh_concurrency.md)).
2. **Upload Returning a Stable ID**
   Upload photo/video bytes (chunked/resumable preferred for large videos) and get back an immutable remote ID to save in MongoDB.
3. **Direct Browser URL by ID**
   Resolve a remote ID to a direct HTTPS URL usable in `<img>`, `<video>`, `<a download>`, and CSS `background-image` **without** custom `Authorization` headers. Web API returns or redirects to URLs rather than proxying bytes.
4. **Storage Quota Reporting**
   Return `(used_bytes, limit_bytes)` so `DiffsAssigner` can balance uploads across accounts—or enforce a user-configured cap tracked via a new `file_size` field on `media_items`.
5. **Reconciliation & Cleanup**
   - Paginated listing of app-uploaded remote IDs (for `clean` and `teardown`).
   - Delete-by-ID API (preferred), or a trash folder/album fallback like Google Photos' `'To delete'` album (`TRASH_ALBUM_TITLE`).
6. **Practical Media & Free-Tier Fit**
   - **Thumbnails & video posters:** Server-side resizing and video poster frames are ideal (needed for the gallery grid, map pins, and MCP server `< 5 MiB` fetches at `384×384` and `800×800`). Otherwise, the CLI must generate and upload a thumbnail alongside the original.
   - **Video playback:** HTTP Range support (`Accept-Ranges: bytes`) and browser-playable codecs (or transcoding).
   - **Rate limits & URL TTL:** Enough API/egress headroom for parallel gallery loads, hotlinking allowed from Web UI, and signed URLs valid for `>= 60 min` (matching `webApiHttpCacheInterceptor`) or paired with an explicit `expiresAt`.

---

## 2. Integration Checklist

### 1. Schemas ([database_schema.md](./database_schema.md))
- Add a provider config collection (or generalize `gphotos_configs` into a typed `storage_configs` collection with `provider`, credentials, `token_version`, `last_fencing_token`, and `auth_status`).
- Add provider-agnostic blob fields on `media_items` (e.g., `storage_provider`, `storage_client_id`, `storage_media_item_id`, plus optional `thumbnail_media_item_id`).

### 2. CLI Client (`apps/cli-client`)
- Implement the provider client under `src/photos_drive/shared/core/storage/<provider>/` with:
  - `get_storage_quota()`
  - `upload_media()`
  - `list_all_media_items()`
  - `delete_media_item()` (or trash staging)
  - Coordinated OAuth refresh via `TokenRefreshCoordinator` (if OAuth-based)
- Register it in the storage clients repository so `DiffsAssigner`, `PhotosBackup`, `SystemCleaner`, `teardown`, `usage`, and `config add`/`reauthorize` treat all providers uniformly.

### 3. Web API (`apps/web-api`)
- Implement the read-only client under `src/services/core/storage/<provider>/` wired into `TokenRefreshCoordinator`.
- Map upstream auth errors (`401`/`403`) to `502` and `ReauthRequiredError` / `TokenRefreshTimeoutError` to `503` so Web UI and MCP sessions are never signed out.
- Return normalized URLs (`{ thumbnailUrl, fullUrl, downloadUrl, mimeType, mediaMetadata, expiresAt }`) from a provider-agnostic storage endpoint and `GET /api/v1/media-items/:id/image`, replacing Google Photos' `=w...-h...`, `=d`, and `=dv` suffixes.

### 4. Web UI (`apps/web-ui`) & MCP Server (`apps/mcp-server`)
- Consume normalized `thumbnailUrl`, `fullUrl`, and `downloadUrl` directly in `ImageComponent`, `ImageMapMarkerComponent`, and `MediaViewerComponent`, honoring per-item `expiresAt` in `webApiHttpCacheInterceptor`.
- Ensure `GET /api/v1/media-items/:id/image?width=...&height=...` redirects to a `< 5 MiB` `image/*` URL (including video poster thumbnails) so `PhotosDriveClient.getMediaItemImage` in `apps/mcp-server` works uniformly without forwarding the Photos Drive Bearer JWT.
