import * as tilebelt from '@mapbox/tilebelt';
import {
  cellToLatLng,
  getHexagonEdgeLengthAvg,
  greatCircleDistance,
  polygonToCells,
  UNITS
} from 'h3-js';
import { AlbumId } from '../../core/albums/Albums';
import {
  MediaItemsStore,
  WithinLocation
} from '../../core/media_items/BaseMediaItemsStore';
import {
  mediaIdToString,
  MediaItemId
} from '../../core/media_items/MediaItems';
import { CellId, MapCellsRepository } from './MapCellsRepository';

/** Represents an entry to the heat map.  */
export interface HeatmapPoint {
  cellId: CellId;
  count: number;
  latitude: number;
  longitude: number;
  sampledMediaItemId: MediaItemId;
}

/** Represents a heat map. */
export interface Heatmap {
  points: HeatmapPoint[];
}

/** Represents a tile on the map. */
export interface Tile {
  x: number;
  y: number;
  z: number;
}

/** Filter parameters for generating a heatmap tile. */
export interface HeatmapFilter {
  albumIds?: AlbumId[];
  earliestDateTaken?: Date;
  latestDateTaken?: Date;
  withinLocation?: WithinLocation;
}

export class HeatmapGenerator {
  private mapCellRepository: MapCellsRepository;
  private mediaItemsStore: MediaItemsStore;

  constructor(
    mapCellRepository: MapCellsRepository,
    mediaItemsStore: MediaItemsStore
  ) {
    this.mapCellRepository = mapCellRepository;
    this.mediaItemsStore = mediaItemsStore;
  }

  async getHeatmapForTile(
    tile: Tile,
    filter?: HeatmapFilter,
    options?: { abortController?: AbortController }
  ): Promise<Heatmap> {
    const bbox = tilebelt.tileToBBOX([tile.x, tile.y, tile.z]);
    const polygon = [
      [bbox[0], bbox[1]], // SW: [minLon, minLat]
      [bbox[2], bbox[1]], // SE: [maxLon, minLat]
      [bbox[2], bbox[3]], // NE: [maxLon, maxLat]
      [bbox[0], bbox[3]], // NW: [minLon, maxLat]
      [bbox[0], bbox[1]] // Close polygon
    ];
    const h3Res = tileZoomToH3Resolution(tile.z);
    let cellIds = polygonToCells([polygon], h3Res, true);

    if (filter?.withinLocation) {
      const { latitude, longitude, range } = filter.withinLocation;
      const cellEdgeMeters = getHexagonEdgeLengthAvg(h3Res, UNITS.m);
      const maxCenterDistanceMeters = range + cellEdgeMeters * 2;
      cellIds = cellIds.filter(
        (cid) =>
          greatCircleDistance(
            cellToLatLng(cid),
            [latitude, longitude],
            UNITS.m
          ) <= maxCenterDistanceMeters
      );

      if (cellIds.length === 0) {
        return { points: [] };
      }
    }

    const heatmapCells = await this.mapCellRepository.getHeatmapPointsInCells(
      cellIds,
      filter
        ? {
            albumIds: filter.albumIds,
            earliestDateTaken: filter.earliestDateTaken,
            latestDateTaken: filter.latestDateTaken
          }
        : undefined,
      options
    );

    const nonEmptyCells = heatmapCells.filter(
      (heatmapCell) => heatmapCell.count > 0
    );

    if (nonEmptyCells.length === 0) {
      return { points: [] };
    }

    const sampledMediaItems = await this.mediaItemsStore.bulkGetMediaItemByIds(
      nonEmptyCells.map((cell) => cell.sampledMediaItemId),
      options
    );
    const locationByMediaItemId = new Map(
      sampledMediaItems
        .filter((item) => item.location !== undefined)
        .map((item) => [mediaIdToString(item.id), item.location!])
    );

    const points = nonEmptyCells.map((heatmapCell) => {
      const sampledLocation = locationByMediaItemId.get(
        mediaIdToString(heatmapCell.sampledMediaItemId)
      );
      const [latitude, longitude] = sampledLocation
        ? [sampledLocation.latitude, sampledLocation.longitude]
        : cellToLatLng(heatmapCell.cellId);

      return {
        cellId: heatmapCell.cellId,
        count: heatmapCell.count,
        latitude,
        longitude,
        sampledMediaItemId: heatmapCell.sampledMediaItemId
      };
    });

    if (filter?.withinLocation) {
      const { latitude, longitude, range } = filter.withinLocation;
      const cellEdgeMeters = getHexagonEdgeLengthAvg(h3Res, UNITS.m);
      return {
        points: points.filter(
          (point) =>
            greatCircleDistance(
              [point.latitude, point.longitude],
              [latitude, longitude],
              UNITS.m
            ) <=
            range + cellEdgeMeters
        )
      };
    }

    return { points };
  }
}

export function tileZoomToH3Resolution(zoom: number): number {
  return Math.max(1, Math.min(12, Math.floor((zoom + 1) / 1.4)));
}
