# Heatmap Design & Implementation

Photos Drive renders a Google Photos-style interactive map using **slippy tiles** at the HTTP boundary (for easy caching) and **[Uber's H3 hex grid](https://www.uber.com/blog/h3)** in MongoDB (for fast, uniform aggregation).

It supports filtering by **album** (including nested sub-albums), **date range**, and **circular region**, and transitions smoothly from a global heatmap down to street-level density dots and clickable photo clusters.

```mermaid
flowchart LR
    UI["Web UI<br/>Mapbox GL + tilebelt"] -->|"GET /api/v1/maps/heatmap"| API["Web API<br/>HeatmapGenerator"]
    API -->|"tile -> H3 cells"| Repo["MapCellsRepositoryImpl"]
    Repo -->|"Parallel $match + $group"| DB[("MongoDB Shards<br/>map_cells")]
    DB -->|"Counts + sample ID"| API
    API -->|"Lat/Lng points"| UI
```

---

## 1. Write Path — Indexing H3 Cells (`apps/cli-client`)

When the CLI backs up a geotagged photo (`MongoDBMapCellsRepository.add_media_item`), it computes the item's finest H3 cell (`res = 15`) and writes all 16 ancestor cells (`res = 0..15`) into `photos_drive.map_cells`:

```python
MAX_CELL_RESOLUTION = 15

finest_cell = h3.latlng_to_cell(lat, lng, MAX_CELL_RESOLUTION)
cell_ids = {h3.cell_to_parent(finest_cell, res) for res in range(MAX_CELL_RESOLUTION + 1)}

docs = [
    {
        "cell_id": cid,
        "album_id": album_id_to_string(media_item.album_id),
        "media_item_id": media_item_id_to_string(media_item.id),
        "date_taken": media_item.date_taken,
    }
    for cid in cell_ids
]
collection.insert_many(docs, session=session)
```

Two compound indexes back map queries (created by `photos_drive_cli db initialize-map-cells-db` and `backfill-map-cells-dates`):
- `{ cell_id: 1, album_id: 1, media_item_id: 1 }`
- `{ cell_id: 1, date_taken: 1, album_id: 1 }`

---

## 2. Query Path — Tile Aggregation (`apps/web-api`)

**Endpoint:** `GET /api/v1/maps/heatmap` (`src/routes/heatmap/get_heatmap_points.ts`)

| Query Param | Notes |
|---|---|
| `x`, `y`, `z` | Required slippy map tile coordinates. |
| `albumId`, `includeSubAlbums` | `"root"` or `<clientId>:<objectId>`. When `includeSubAlbums=true` on a non-root album, Web API resolves all descendant album IDs across shards. |
| `earliest`, `latest` | Optional ISO-8601 `date_taken` range. |
| `latitude`, `longitude`, `range` | Optional circular filter (`range` in meters); all three must be provided together. |

### How `HeatmapGenerator` resolves a tile

1. **Tile → H3 cells:** Converts `[x, y, z]` to a bounding-box polygon via `@mapbox/tilebelt`, picks the H3 resolution, and calls `polygonToCells`:
   ```ts
   export function tileZoomToH3Resolution(zoom: number): number {
     return Math.max(1, Math.min(12, Math.floor((zoom + 1) / 1.4)));
   }
   ```
   Capping at H3 resolution `12` keeps high-zoom cell counts small while `floor((zoom + 1) / 1.4)` keeps density smooth across zooms.

2. **Optional region pre-filter:** If `withinLocation` is set, cells farther than `range + 2 * cellEdgeMeters` from the circle center are dropped before querying MongoDB.

3. **Shard fan-out:** `MapCellsRepositoryImpl` runs a `$match` + `$group` aggregation across every MongoDB shard in parallel (`MAX_QUERY_TIME_MS = 5000`, `AbortController`-aware), summing counts per `cell_id` and picking one `sampledMediaItemId`.

4. **Point coordinates & region post-filter:** `HeatmapGenerator` bulk-fetches the sampled media items from `MediaItemsStore` and plots each cell at the sampled photo's actual GPS `[latitude, longitude]` (falling back to `cellToLatLng(cellId)` if unavailable). If `withinLocation` is active, points beyond `range + cellEdgeMeters` are trimmed.

---

## 3. Render Path — Mapbox GL & Clusters (`apps/web-ui`)

### Fetching Tiles (`ImagesMapViewerComponent` + `ImagesMapStore`)

- **Debounced viewport updates:** `moveend` is debounced by `150ms` (`MOVE_END_DEBOUNCE_MS`).
- **Capped tile zoom:** Slippy tile requests clamp zoom to `1..14` (`MAX_TILE_ZOOM = 14`), avoiding tile explosions even though Mapbox GL zooms up to `22`.
- **Smooth updates & caching:** `ImagesMapStore` deduplicates identical tile+filter keys, fetches at most `4` tiles concurrently (`MAX_CONCURRENCY = 4`), uses the HTTP cache interceptor, and keeps `lastHeatmap` rendered while new tiles load so the heatmap never flickers.

### Visual Layers

| Layer | Active Zoom | Behavior |
|---|---|---|
| **Heatmap** (`heatmap-layer`) | `0` – `16` | Placed *below* map labels (`getFirstSymbolLayerId`). Uses `log10(count + 1)` weight & radius scaling, a yellow → orange → deep-red ramp, and fades out across zooms `13`–`16`. |
| **Density dots** (`heatmap-points-layer`) | `12` – `22` | Placed *below* map labels. Crossfades in across zooms `12`–`14` with count-scaled orange/red circles and white outlines. |
| **Photo markers** (`Supercluster` + `ImageMapMarkerComponent`) | All zooms | Client-side clustering (`radius: 60`, `maxZoom: 21`) showing thumbnail pins with count badges. Clicking a single photo opens `MediaViewerComponent`; clicking a cluster eases in to `expansionZoom`. Old Angular markers and subscriptions are cleaned up on every update. |
| **Overlays** | Optional | Blue circle overlay for active region filters (`region-filter-*`) and an optional debug tile grid (`tile-grid-*`). |
