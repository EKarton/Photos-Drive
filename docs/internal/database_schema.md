# Database Schemas & Indexing

All MongoDB databases in Photos Drive use the database name **`photos_drive`**.

## Global Object Identification

Because metadata and vector embeddings are sharded across multiple MongoDB databases, every distributed entity is uniquely identified by a **`<storeId>:<objectId>`** pair (colon-delimited):

- **Album ID:** `<clientId>:<objectId>` — where `clientId` is the `_id` of an entry in `mongodb_configs` and `objectId` is the `_id` of a document in that shard's `albums` collection. Web API and MCP endpoints also accept the special alias `"root"`, which resolves to the `root_album` config document.
- **Media Item ID:** `<clientId>:<objectId>` — where `clientId` is the metadata shard ID and `objectId` is the `_id` in that shard's `media_items` collection.
- **Embedding ID:** `<vectorStoreId>:<objectId>` — where `vectorStoreId` is the `_id` of an entry in `vector_store_configs` and `objectId` is the `_id` in that shard's `media_item_embeddings` collection.
- **Google Photos Media Item ID (Web API route param):** `<gphotosClientId>:<gphotosMediaItemId>` — used by `GET /api/v1/storage/gphotos/media-items/:gMediaItemId`.

> **Cross-shard invariant:** Child albums, media items, and `map_cells` documents may reside on different MongoDB shards from their parent album. Always fan out queries across all configured shards rather than querying only the parent album's shard.

---

## 1. Config Store

There is a single Config Store per deployment (stored either in a MongoDB `photos_drive` database or in a local INI file). It registers every Metadata/Maps shard, Vector Store shard, and Google Photos storage account, along with the root album pointer and distributed locks.

### MongoDB Collections (`photos_drive`)

- **`root_album`**
  Contains a single document pointing to the root album:

  ```json
  {
    "_id": "ObjectId",
    "client_id": "ObjectId",  // _id of the mongodb_configs shard holding the root album
    "object_id": "ObjectId"   // _id of the root album document in that shard's albums collection
  }
  ```

- **`mongodb_configs`**
  Registers MongoDB shards used by the Metadata & Maps store (`albums`, `media_items`, `map_cells`):

  ```json
  {
    "_id": "ObjectId",                        // Shard clientId
    "name": "string",                         // Human-readable shard name
    "read_only_connection_string": "string",  // Used by Web API
    "read_write_connection_string": "string"  // Used by CLI Client
  }
  ```

- **`gphotos_configs`**
  Stores OAuth2 credentials and concurrency metadata for unionized Google Photos accounts (see [token_refresh_concurrency.md](./token_refresh_concurrency.md) for the versioned-pull and fenced refresh protocol):

  ```json
  {
    "_id": "ObjectId",              // Unique Google Photos account clientId
    "name": "string",               // Human-readable account name
    "read_write_credentials": {
      "token": "string",            // OAuth2 access token
      "token_uri": "string",        // OAuth2 token endpoint URI
      "refresh_token": "string",    // OAuth2 refresh token
      "client_id": "string",        // OAuth2 client ID
      "client_secret": "string",    // OAuth2 client secret
      "expires_at": "Date"          // Optional UTC expiration timestamp of the access token
    },
    "token_version": "int",         // Optional monotonic version incremented on each refresh/reauth (default 0)
    "last_fencing_token": "int",    // Optional highest distributed lock fencing token committed (default 0)
    "auth_status": "string"         // Optional status: "ACTIVE" (default) or "REAUTH_REQUIRED"
  }
  ```

- **`vector_store_configs`**
  Registers MongoDB Atlas shards used by the Vector Store:

  ```json
  {
    "_id": "ObjectId",                        // Shard vectorStoreId
    "name": "string",                         // Human-readable name
    "type": "mongodb-vector-store-type",      // Vector store implementation discriminator
    "read_only_connection_string": "string",  // Used by Web API
    "read_write_connection_string": "string"  // Used by CLI Client
  }
  ```

- **`distributed_locks`**
  Stores lease-based distributed locks with monotonic fencing tokens shared across CLI processes and Web API workers/replicas (`token_refresh:<gphotos_config_id>` and `cli_write`). Lock documents are never deleted on release (`expires_at` is reset to Unix epoch `0`) so `fencing_token` increases monotonically forever:

  ```json
  {
    "_id": "string",                // Lock key (e.g. "token_refresh:<ObjectId>" or "cli_write")
    "owner": "string | null",       // Unique holder identifier, or null when released
    "fencing_token": "int",         // Strictly monotonically increasing integer per acquisition
    "acquired_at": "Date",          // MongoDB server UTC timestamp when acquired
    "expires_at": "Date",           // MongoDB server UTC lease expiration (epoch 0 when released)
    "metadata": "object | null"     // Optional diagnostic context (e.g. CLI command, host, pid)
  }
  ```

### Local INI File Alternative

When configured via `--config-file` (CLI) / `VAULT_FILE_PATH` (Web API), each config entry is an INI section keyed by its `ObjectId` string with a `type` discriminator (`root_album`, `mongodb_config`, `gphotos_config`, and `mongodb_vector_store` in CLI / `mongodb_vector_store_config` in Web API). Google Photos sections use canonical `read_write_*` keys (`read_write_token`, `read_write_refresh_token`, `read_write_token_uri`, `read_write_client_id`, `read_write_client_secret`, optional `read_write_expires_at`, `token_version`, `last_fencing_token`, `auth_status`), while both CLI and Web API readers also accept legacy `read_write_credentials_*` keys. Cross-process locking uses sibling `<config_path>.<sanitized_key>.lock` directories and `.fencing` counter files.

---

## 2. Metadata & Maps Store

Unioned across one or more MongoDB shards registered in `mongodb_configs`. Each shard has the following collections inside database `photos_drive`:

- **`albums`**
  Stores album hierarchy metadata:

  ```json
  {
    "_id": "ObjectId",                  // Unique objectId within this shard
    "name": "string",                   // Album name (typically folder name)
    "parent_album_id": "string | null"  // "<clientId>:<objectId>" of parent album, or null for the root album
  }
  ```

- **`media_items`**
  Stores metadata for each photo or video:

  ```json
  {
    "_id": "ObjectId",                    // Unique objectId within this shard
    "file_name": "string",                // Original filename of the photo or video
    "file_hash": "Binary",                // xxHash binary digest of file contents (deduplication/diffing)
    "gphotos_client_id": "string",        // Stringified ObjectId referencing gphotos_configs._id
    "gphotos_media_item_id": "string",    // Media item ID within Google Photos
    "album_id": "string",                 // Parent album ID in "<clientId>:<objectId>" format
    "width": "int",                       // Media width in pixels
    "height": "int",                      // Media height in pixels
    "date_taken": "Date",                 // Original capture timestamp (UTC)
    "mime_type": "string",                // MIME type (e.g. "image/jpeg", "video/mp4")
    "location": {                         // Optional GeoJSON Point (present when geotagged)
      "type": "Point",
      "coordinates": ["double", "double"] // [longitude, latitude]
    },
    "embedding_id": "string"              // Optional "<vectorStoreId>:<objectId>" referencing media_item_embeddings
  }
  ```

  **Indexes:**
  - `location_index`: `{ "location": "2dsphere" }` (auto-created by `MongoDBMediaItemsRepository` for geospatial radius queries).

- **`map_cells`**
  Stores the H3 geospatial index for all geotagged media items (see [Heatmap Design & Implementation](./heatmap_doc.md)). Each geotagged media item is indexed at every H3 resolution from `0` through `15` (`MAX_CELL_RESOLUTION = 15`, producing 16 documents per item):

  ```json
  {
    "_id": "ObjectId",          // Auto-generated document ID
    "cell_id": "string",        // H3 cell index hex string (e.g. "8f2830828052d25")
    "media_item_id": "string",  // Media item ID in "<clientId>:<objectId>" format
    "album_id": "string",       // Album ID in "<clientId>:<objectId>" format
    "date_taken": "Date"        // Capture timestamp copied from media_items for map date filtering
  }
  ```

  **Indexes** (created by `photos_drive_cli db initialize-map-cells-db` and `photos_drive_cli db backfill-map-cells-dates`):
  - `{ "cell_id": 1, "album_id": 1, "media_item_id": 1 }`
  - `{ "cell_id": 1, "date_taken": 1, "album_id": 1 }`

---

## 3. Vector Store

Unioned across one or more MongoDB Atlas shards registered in `vector_store_configs`. Each shard contains the following collection inside database `photos_drive`:

- **`media_item_embeddings`**
  Stores 768-dimensional L2-normalized CLIP image embeddings (`openai/clip-vit-large-patch14`, queried with `Xenova/clip-vit-large-patch14` text embeddings from Web UI and MCP Server):

  ```json
  {
    "_id": "ObjectId",          // Unique objectId within this vector store shard
    "embedding": "Binary",      // BSON BinaryVector (FLOAT32, 768 dimensions, L2-normalized)
    "media_item_id": "string",  // Media item ID in "<clientId>:<objectId>" format
    "date_taken": "Date"        // Capture timestamp used for pre-filtered vector search
  }
  ```

  **Atlas Vector Search Index** (`vector_index`, type `vectorSearch`, auto-created by `MongoDbVectorStore`):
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
