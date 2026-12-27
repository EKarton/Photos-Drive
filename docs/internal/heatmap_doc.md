# Heatmap Design & Implementation

## Background

Photos Drive renders an interactive, Google Photos-style map view of geotagged media items. The design satisfies three goals:

1. **Fast viewport updates** as the user pans and zooms across the globe.
2. **Filtered heatmaps and photo clusters** supporting folder/album (`albumId` + `includeSubAlbums`), date range (`earliest` / `latest`), and circular region (`latitude`, `longitude`, `range`) filters.
3. **Smooth visual transitions** from global/regional heatmaps down to street-level photo density dots and clickable thumbnail clusters.

## Architecture Overview

The heatmap combines **slippy map tiles** (for cacheable viewport partitioning on the client/API boundary) with **[Uber's H3 geospatial index](https://www.uber.com/blog/h3)** (for fast, uniform hexagonal aggregation in MongoDB):

```mermaid
flowchart LR
    UI["Web UI (Mapbox GL + tilebelt)"] -->|"GET /api/v1/maps/heatmap?x=&y=&z=&filters"| API["Web API (HeatmapGenerator)"]
    API -->|"tileToBBOX + polygonToCells(h3Res)"| Repo["MapCellsRepositoryImpl"]
    Repo -->|"Parallel $match + $group across shards"| Mongo["MongoDB Shards (photos_drive.map_cells)"]
    Mongo -->|"cellId counts + sampledMediaItemId"| API
    API -->|"cellToLatLng + points[]"| UI
    UI -->|"Heatmap layer + Circle dots + Supercluster markers"| User["Interactive Map"]
```

---

## 1. Indexing Write Path (`apps/cli-client`)

When a geotagged media item is backed up (`MongoDBMapCellsRepository.add_media_item` in `apps/cli-client/src/photos_drive/shared/features/maps/repository/mongodb.py`), the CLI computes its H3 cell at the finest resolution (`MAX_CELL_RESOLUTION = 15`) and inserts one document for every ancestor resolution from `0` through `15` (16 documents per photo):

```python
MAX_CELL_RESOLUTION = 15

cell_id = h3.latlng_to_cell(
    media_item.location.latitude,
    media_item.location.longitude,
    MAX_CELL_RESOLUTION,
)
cell_ids = {
    h3.cell_to_parent(cell_id, res)
    for res in range(0, MAX_CELL_RESOLUTION + 1)
}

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

- **Database & collection:** `photos_drive.map_cells` across all sharded metadata databases.
- **Indexes:** `{ cell_id: 1, album_id: 1, media_item_id: 1 }` and `{ cell_id: 1, date_taken: 1, album_id: 1 }` (created by `photos_drive_cli db initialize-map-cells-db` and `photos_drive_cli db backfill-map-cells-dates`).

---

## 2. Query & Aggregation Path (`apps/web-api`)

Endpoint: `GET /api/v1/maps/heatmap` (`apps/web-api/src/routes/heatmap/get_heatmap_points.ts`), rate-limited (`100` req / 15 min) and protected by authentication, authorization, Zod query validation, and `AbortController` cancellation.

Supported query parameters:
- `x`, `y`, `z` (required): slippy tile coordinates.
- `albumId` (`"root"` or `<clientId>:<objectId>`) and `includeSubAlbums` (`"true"` | `"false"`): when `includeSubAlbums=true` on a non-root album, `albumsRepo.listDescendantAlbumIds` resolves the full descendant album set across shards; for `"root"` with `includeSubAlbums=true`, the album filter is omitted so all items match.
- `earliest`, `latest` (ISO-8601 datetime): filters `date_taken`.
- `latitude`, `longitude`, `range` (all three together, `range` in meters): circular region filter.

### Tile-to-H3 Resolution & Shard Fan-Out

In `HeatmapGenerator.getHeatmapForTile` (`apps/web-api/src/services/features/maps/HeatmapGenerator.ts`):

1. **Tile polygon to H3 cells:**
   ```ts
   const bbox = tilebelt.tileToBBOX([tile.x, tile.y, tile.z]);
   const polygon = [
     [bbox[0], bbox[1]], // SW: [minLon, minLat]
     [bbox[2], bbox[1]], // SE: [maxLon, minLat]
     [bbox[2], bbox[3]], // NE: [maxLon, maxLat]
     [bbox[0], bbox[3]], // NW: [minLon, maxLat]
     [bbox[0], bbox[1]], // Close polygon
   ];
   const h3Res = tileZoomToH3Resolution(tile.z);
   let cellIds = polygonToCells([polygon], h3Res, true);
   ```
   The zoom-to-resolution curve is tuned for smooth density continuity across zoom levels and capped at H3 resolution 12:
   ```ts
   export function tileZoomToH3Resolution(zoom: number): number {
     return Math.max(1, Math.min(12, Math.floor((zoom + 1) / 1.4)));
   }
   ```

2. **Optional region pre-filtering:** When `withinLocation` is set, candidate `cellIds` are pruned before querying MongoDB to cells whose center is within `range + 2 * getHexagonEdgeLengthAvg(h3Res, UNITS.m)`.

3. **Multi-shard MongoDB aggregation:** `MapCellsRepositoryImpl.getHeatmapPointsInCells` (`apps/web-api/src/services/features/maps/MapCellsRepositoryImpl.ts`) fans out a `$match` + `$group` pipeline across all MongoDB shards in parallel (with `MAX_QUERY_TIME_MS = 5000` and request abort signal):
   ```js
   [
     { $match: { cell_id: { $in: cellIds }, /* optional album_id, date_taken */ } },
     {
       $group: {
         _id: '$cell_id',
         count: { $sum: 1 },
         sampleMediaItemId: { $first: '$media_item_id' }
       }
     }
   ]
   ```
   Shard results are summed per `cell_id`, converted to center coordinates via `cellToLatLng(cellId)`, and (when `withinLocation` is active) post-filtered to `greatCircleDistance <= range + cellEdgeMeters`.

---

## 3. Client Tile Fetching & Rendering (`apps/web-ui`)

### Viewport Tile Calculation & Caching

In `ImagesMapViewerComponent` (`apps/web-ui/src/app/content-page/images-view/images-map/images-map-viewer/images-map-viewer.component.ts`):

- Map `moveend` events are debounced by `MOVE_END_DEBOUNCE_MS = 150ms`.
- Visible slippy map tiles are computed from `map.getBounds()` (clamped to `[-89.9999, 89.9999]` lat and `[-179.9999, 179.9999]` lng) at zoom `Math.min(MAX_TILE_ZOOM, Math.max(1, Math.floor(map.getZoom())))`, where **`MAX_TILE_ZOOM = 14`** (preventing redundant high-zoom tile explosions when zoomed past 14 while Mapbox GL supports up to `maxZoom: 22`).
- `ImagesMapStore` (`images-map.store.ts`) deduplicates requests using a canonical key of sorted tile IDs + active filters, fetches tiles with `MAX_CONCURRENCY = 4`, leverages the Web API HTTP cache interceptor, and preserves `lastHeatmap` while subsequent tile requests are in-flight so the map never flashes empty.

### Mapbox GL Layers & Clustering

1. **Google Photos-Style Heatmap (`heatmap-layer`, `type: 'heatmap'`, `maxzoom: 16`):**
   - Inserted below the basemap's first `symbol` layer (`getFirstSymbolLayerId`) so city and street labels remain legible over dense hotspots.
   - `heatmap-weight`: logarithmic `log10(count + 1)` mapped `[0, 2.5] → [0, 1]`.
   - `heatmap-intensity`: zoom-interpolated `1.0` (`z0`) → `1.6` (`z10`) → `2.2` (`z14`).
   - `heatmap-color`: warm yellow → amber → orange → deep red ramp (`rgba(255,235,59,0)` to `rgba(183,28,28,1)`).
   - `heatmap-radius`: scaled jointly by zoom (`z0`, `z10`, `z14`) and `log10(count + 1)`.
   - `heatmap-opacity`: fades smoothly from `0.85` (`z13`) → `0.25` (`z15`) → `0` (`z16`).

2. **Street-Level Density Dots (`heatmap-points-layer`, `type: 'circle'`, `minzoom: 12`):**
   - Also placed below map labels; crossfades in across zooms `12`–`14` (`circle-opacity: 0 → 0.85`) with count-scaled radius, orange-to-red fill, and a white outline.

3. **Clustered Photo Thumbnail Markers (`Supercluster` + `ImageMapMarkerComponent`):**
   - Built client-side via `Supercluster` (`radius: 60`, `maxZoom: map.getMaxZoom() - 1` = `21`), summing point `count` into each cluster badge and picking a representative leaf's `sampledMediaItemId`.
   - Clicking a single-photo marker opens `MediaViewerComponent`; clicking a multi-photo cluster smoothly eases to `supercluster.getClusterExpansionZoom(...)`.
   - All Angular marker component refs and click subscriptions are explicitly destroyed and unsubscribed in `clearImageMarkers()` on every update and `ngOnDestroy`.

4. **Overlays:**
   - Optional circular region filter polygon (`region-filter-fill` / `region-filter-outline`) that automatically eases the camera to fit the selected radius.
   - Optional debug slippy-tile grid (`tile-grid-fill` / `tile-grid-outline`).
