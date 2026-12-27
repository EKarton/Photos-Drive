# Integrating New Photo Storage Substrates

Photos Drive stores all metadata, folder/album structure, H3 map cells, and CLIP embeddings in MongoDB, treating external photo/cloud storage accounts strictly as **blob stores** that can be unionized together.

This note summarizes the bare minimum requirements for a storage provider and what needs to be wired up across the monorepo to add one.

## 1. Bare Minimum Provider Requirements

1. **Headless / Long-Lived Auth**: API key, service credentials, or OAuth 2.0 with offline `refresh_token` (rotating refresh tokens per RFC 9700 are supported via `DistributedLockStore` + `TokenRefreshCoordinator`; see [Token Refresh Concurrency](./token_refresh_concurrency.md)).
2. **Upload Returning a Stable Remote ID**: Upload photo/video bytes (chunked/resumable preferred for large videos) and receive an immutable object ID/key to store in MongoDB.
3. **Read-by-ID Returning a Direct Browser URL**: Given a remote ID, return a direct HTTPS URL usable in `<img>`, `<video>`, `<a download>`, and CSS `background-image` **without** custom `Authorization` headers (Web API redirects or returns URLs rather than proxying bytes).
4. **Storage Quota Reporting**: An API returning `(used_bytes, limit_bytes)` so `DiffsAssigner` can balance uploads across unionized accounts (or a fixed user-configured cap tracked via a new `file_size` field on `media_items`).
5. **Reconciliation & Cleanup**:
   - Paginated listing of app-uploaded remote IDs (for `clean` and `teardown`).
   - Delete-by-ID API (preferred), or a trash folder/album fallback like Google Photos' `'To delete'` album (`TRASH_ALBUM_TITLE`).
6. **Media Serving & Free-Tier Practicalities**:
   - **Thumbnails & video posters**: Ideal if the provider generates resized thumbnails and video poster frames (needed for grid view, map marker pins, and MCP server `< 5 MiB` fetches at `384×384` and `800×800`); otherwise the CLI must generate and upload a small thumbnail alongside the original.
   - **Video playback**: HTTP Range support (`Accept-Ranges: bytes`) and browser-playable codecs (or provider transcoding).
   - **Rate limits, egress & URL TTL**: Enough API/egress headroom for parallel gallery loads, hotlinking allowed from Web UI, and either signed URLs valid for `>= 60 min` (matching `webApiHttpCacheInterceptor`'s 1-hour TTL) or explicit `expiresAt` respected by Web UI's cache.

## 2. How to Integrate a New Substrate

To unionize a new storage provider alongside Google Photos:

1. **Config & Metadata Schema** ([`docs/internal/database_schema.md`](./database_schema.md))
   - Add a provider config entry (or generalize `gphotos_configs` into a typed `storage_configs` collection with `provider` + credentials + `token_version` / `last_fencing_token` / `auth_status`).
   - Store a provider-agnostic reference on each `media_items` document (e.g., `storage_provider`, `storage_client_id`, `storage_media_item_id`, plus optional `thumbnail_media_item_id` if the provider lacks server-side thumbnails).
2. **CLI Client (`apps/cli-client`)**
   - Implement a provider client under `src/photos_drive/shared/core/storage/<provider>/` supporting: `get_storage_quota()`, `upload_media()`, `list_all_media_items()`, `delete_media_item()` (or trash-staging), and coordinated token refresh if OAuth-based.
   - Register it in the storage clients repository so `DiffsAssigner` (upload placement across all unionized accounts), `PhotosBackup`, `SystemCleaner` (`clean`), `teardown`, `usage`, and `config add/reauthorize` treat all providers uniformly.
3. **Web API (`apps/web-api`)**
   - Implement the read-only provider client under `src/services/core/storage/<provider>/` wired into `TokenRefreshCoordinator` (mapping upstream `401`/`403` to `502` and `ReauthRequiredError` / `TokenRefreshTimeoutError` to `503` so Web UI/MCP sessions are never signed out).
   - Return normalized media URLs (`{ thumbnailUrl, fullUrl, downloadUrl, mimeType, mediaMetadata, expiresAt }`) from a provider-agnostic storage details endpoint and `GET /api/v1/media-items/:id/image` instead of relying on Google Photos' `=w...-h...` / `=d` / `=dv` URL suffixes (currently used in `ImageComponent`, `MediaViewerComponent`, and `get_media_item_image.ts`).
4. **Web UI (`apps/web-ui`) & MCP Server (`apps/mcp-server`)**
   - Consume the normalized `thumbnailUrl` / `fullUrl` / `downloadUrl` directly in `ImageComponent`, `ImageMapMarkerComponent`, and `MediaViewerComponent`, and respect per-item `expiresAt` in `webApiHttpCacheInterceptor`.
   - Ensure `GET /api/v1/media-items/:id/image?width=...&height=...` redirects to a `< 5 MiB` `image/*` URL (including video poster thumbnails) so `PhotosDriveClient.getMediaItemImage` in `apps/mcp-server` works identically across providers without forwarding the Photos Drive Bearer JWT.
