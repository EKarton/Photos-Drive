import { AlbumId } from '../../core/albums/Albums';
import { MediaItemId } from '../../core/media_items/MediaItems';

export type CellId = string;

/** Filter parameters for querying map cells. */
export interface MapCellsFilter {
  albumId?: AlbumId;
  albumIds?: AlbumId[];
  earliestDateTaken?: Date;
  latestDateTaken?: Date;
}

/**
 * A class that represents a heatmap cell.
 */
export interface HeatmapPoints {
  cellId: CellId;
  count: number;
  sampledMediaItemId: MediaItemId;
}

/** A class that fetches the map cells from the database. */
export interface MapCellsRepository {
  getHeatmapPointsInCells(
    cellIds: CellId[],
    filter?: MapCellsFilter,
    options?: { abortController?: AbortController }
  ): Promise<HeatmapPoints[]>;
}
