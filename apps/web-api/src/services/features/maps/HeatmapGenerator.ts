import * as tilebelt from '@mapbox/tilebelt';
import {
  cellToLatLng,
  getHexagonEdgeLengthAvg,
  greatCircleDistance,
  polygonToCells,
  UNITS
} from 'h3-js';
import { AlbumId } from '../../core/albums/Albums';
import { WithinLocation } from '../../core/media_items/BaseMediaItemsStore';
import { MediaItemId } from '../../core/media_items/MediaItems';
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
  albumId?: AlbumId;
  albumIds?: AlbumId[];
  earliestDateTaken?: Date;
  latestDateTaken?: Date;
  withinLocation?: WithinLocation;
}

export class HeatmapGenerator {
  private mapCellRepository: MapCellsRepository;

  constructor(mapCellRepository: MapCellsRepository) {
    this.mapCellRepository = mapCellRepository;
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
            albumId: filter.albumId,
            albumIds: filter.albumIds,
            earliestDateTaken: filter.earliestDateTaken,
            latestDateTaken: filter.latestDateTaken
          }
        : undefined,
      options
    );

    const points = heatmapCells
      .filter((heatmapCell) => heatmapCell.count > 0)
      .map((heatmapCell) => {
        const [latitude, longitude] = cellToLatLng(heatmapCell.cellId);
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

function tileZoomToH3Resolution(zoom: number): number {
  return Math.max(1, Math.min(15, zoom - 1));
  // return Math.min(15, Math.max(1, Math.floor(zoom / 1.5)));
}
