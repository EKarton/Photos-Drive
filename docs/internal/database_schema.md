# Database Schemas & Indexing

All MongoDB databases in Photos Drive use the database name **`photos_drive`**.

## At a Glance

| Store | Sharded? | Collections (`photos_drive.*`) | Purpose |
|---|---|---|---|
| **Config Store** | No (1 DB or INI file) | `root_album`, `mongodb_configs`, `gphotos_configs`, `cloudinary_configs`, `vector_store_configs`, `distributed_locks` | Shard registry, storage credentials, root album pointer, distributed locks |
| **Metadata & Maps** | Yes (`mongodb_configs`) | `albums`, `media_items`, `map_cells` | Folder hierarchy, photo/video metadata, H3 spatial index |
| **Vector Store** | Yes (`vector_store_configs`) | `media_item_embeddings` | 768-dim CLIP embeddings for semantic search |

---

## ID Format

Because data is sharded across multiple MongoDB databases, distributed IDs pair the shard's config `_id` with the document's `_id` using a **colon (`:`)**:

- **Album ID:** `<clientId>:<objectId>` (Web API and MCP also accept `"root"`, which resolves to `root_album`)
- **Media Item ID:** `<clientId>:<objectId>`
- **Embedding ID:** `<vectorStoreId>:<objectId>`
- **Storage Media Item ID (API param):** `<storageClientId>:<storageMediaItemId>` (for Cloudinary, `<storageMediaItemId>` is formatted as `image:<publicId>` or `video:<publicId>`)

> **Cross-shard rule:** Child albums, media items, and `map_cells` can live on different shards than their parent album. Always query across all configured shards.

---

## 1. Config Store

Every deployment has one Config Store (a MongoDB database or a local INI file).

### `root_album`
A single document pointing to the root album:

```json
{
  "_id": "ObjectId",
  "client_id": "ObjectId",  // mongodb_configs._id
  "object_id": "ObjectId"   // albums._id on that shard
}
```

### `mongodb_configs`
Connection strings for each Metadata & Maps shard:

```json
{
  "_id": "ObjectId",                        // Shard clientId
  "name": "string",
  "read_only_connection_string": "string",  // Used by Web API
  "read_write_connection_string": "string"  // Used by CLI Client
}
```

### `gphotos_configs`
OAuth2 credentials and refresh-coordination metadata for each Google Photos account (see [Token Refresh Concurrency](./token_refresh_concurrency.md)):

```json
{
  "_id": "ObjectId",              // Storage account clientId
  "name": "string",
  "read_write_credentials": {
    "token": "string",
    "token_uri": "string",
    "refresh_token": "string",
    "client_id": "string",
    "client_secret": "string",
    "expires_at": "Date"          // Optional UTC expiry
  },
  "token_version": "int",         // Monotonic version (default 0)
  "last_fencing_token": "int",    // Highest lock fencing token committed (default 0)
  "auth_status": "string"         // "ACTIVE" (default) or "REAUTH_REQUIRED"
}
```

### `cloudinary_configs`
Credentials and credit-reservation settings for each Cloudinary account (assets are uploaded as `authenticated` so they are never publicly discoverable and are served via locally signed SHA-256 URLs):

```json
{
  "_id": "ObjectId",              // Storage account clientId
  "name": "string",
  "cloud_name": "string",
  "api_key": "string",
  "api_secret": "string",
  "reserved_credits": "float"     // Optional monthly credits reserved for bandwidth/transforms (default 5.0)
}
```

### `vector_store_configs`
Connection strings for each MongoDB Atlas vector store shard:

```json
{
  "_id": "ObjectId",                        // Shard vectorStoreId
  "name": "string",
  "type": "mongodb-vector-store-type",
  "read_only_connection_string": "string",  // Used by Web API
  "read_write_connection_string": "string"  // Used by CLI Client
}
```

### `distributed_locks`
Shared lease locks for `token_refresh:<gphotos_config_id>` and `cli_write`. Documents are **never deleted** on release (`expires_at` is reset to epoch `0`) so `fencing_token` increases monotonically forever:

```json
{
  "_id": "string",            // Lock key (e.g. "token_refresh:<ObjectId>" or "cli_write")
  "owner": "string | null",   // Holder ID, or null when released
  "fencing_token": "int",     // Strictly increasing per acquisition
  "acquired_at": "Date",      // MongoDB server UTC time
  "expires_at": "Date",       // MongoDB server UTC time (1970-01-01 when released)
  "metadata": "object | null" // Diagnostic context (e.g. CLI command, host, pid)
}
```

### Local INI File Alternative
When using `--config-file` (CLI) or `VAULT_FILE_PATH` (Web API), each config document is an INI section keyed by its `ObjectId` string with a `type` field (`root_album`, `mongodb_config`, `gphotos_config`, `cloudinary_config`, and `mongodb_vector_store` in CLI / `mongodb_vector_store_config` in Web API).

Google Photos sections write canonical `read_write_*` keys (`read_write_token`, `read_write_refresh_token`, etc.) and readers also fall back to legacy `read_write_credentials_*` keys. Cross-process locks live beside the INI file as `<config_path>.<key>.lock` directories and `.fencing` files.

---

## 2. Metadata & Maps Store

Unioned across all shards in `mongodb_configs`. Each shard has three collections:

### `albums`
```json
{
  "_id": "ObjectId",
  "name": "string",
  "parent_album_id": "string | null" // "<clientId>:<objectId>", or null for root
}
```

### `media_items`
Each document holds per-provider optional storage pointers so a media item may live in Google Photos, Cloudinary, or both for multi-provider redundancy:

```json
{
  "_id": "ObjectId",
  "file_name": "string",
  "file_hash": "Binary",                // xxHash binary digest (used for diffing)
  "gphotos_client_id": "string",        // Optional: Google Photos config _id
  "gphotos_media_item_id": "string",    // Optional: Remote Google Photos media item ID
  "cloudinary_client_id": "string",     // Optional: Cloudinary config _id
  "cloudinary_media_item_id": "string", // Optional: Remote Cloudinary ID ("image:<publicId>" / "video:<publicId>")
  "album_id": "string",                 // "<clientId>:<objectId>"
  "width": "int",
  "height": "int",
  "date_taken": "Date",                 // UTC capture timestamp
  "mime_type": "string",                // e.g. "image/jpeg", "video/mp4"
  "location": {                         // Optional GeoJSON Point
    "type": "Point",
    "coordinates": ["double", "double"] // [longitude, latitude]
  },
  "embedding_id": "string"              // Optional "<vectorStoreId>:<objectId>"
}
```
**Index:** `location_index` on `{ "location": "2dsphere" }` (auto-created by `MongoDBMediaItemsRepository`).

### `map_cells`
H3 spatial index for geotagged items (see [Heatmap Design & Implementation](./heatmap_doc.md)). Every geotagged item inserts **16 documents**—one for each H3 resolution from `0` through `15`:

```json
{
  "_id": "ObjectId",
  "cell_id": "string",        // H3 hex index (e.g. "8f2830828052d25")
  "media_item_id": "string",  // "<clientId>:<objectId>"
  "album_id": "string",       // "<clientId>:<objectId>"
  "date_taken": "Date"        // Copied from media_items for map date filtering
}
```
**Indexes** (created by `photos_drive_cli db initialize-map-cells-db` and `backfill-map-cells-dates`):
- `{ "cell_id": 1, "album_id": 1, "media_item_id": 1 }`
- `{ "cell_id": 1, "date_taken": 1, "album_id": 1 }`

---

## 3. Vector Store

Unioned across all MongoDB Atlas shards in `vector_store_configs`.

### `media_item_embeddings`
Stores 768-dimensional L2-normalized CLIP embeddings (`openai/clip-vit-large-patch14`):

```json
{
  "_id": "ObjectId",
  "embedding": "Binary",      // BSON BinaryVector (FLOAT32, 768 dims)
  "media_item_id": "string",  // "<clientId>:<objectId>"
  "date_taken": "Date"        // Used for pre-filtered vector search
}
```

**Atlas Vector Search Index** (`vector_index`, auto-created by `MongoDbVectorStore`):
```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "similarity": "dotProduct",
      "numDimensions": 768,
      "quantization": "binary"
    },
    { "type": "filter", "path": "date_taken" },
    { "type": "filter", "path": "media_item_id" }
  ]
}
```
