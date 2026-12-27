import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import {
  filter,
  from,
  map,
  mergeMap,
  switchMap,
  tap,
  toArray,
  withLatestFrom,
} from 'rxjs';

import { authState } from '../../../auth/store';
import { hasFailed, Result, toPending } from '../../../shared/results/results';
import { combineResults } from '../../../shared/results/utils/combineResults';
import { mapResult } from '../../../shared/results/utils/mapResult';
import { takeSuccessfulDataOrElse } from '../../../shared/results/utils/takeSuccessfulDataOrElse';
import {
  GetHeatmapRequest,
  Heatmap,
} from '../../services/web-api/types/heatmap';
import { ListMediaItemsLocationRange } from '../../services/web-api/types/list-media-items';
import { WebApiService } from '../../services/web-api/web-api.service';
import { TileId } from './images-map-viewer/images-map-viewer.component';

export interface ImagesMapState {
  heatmapResult: Result<Heatmap>;
  lastHeatmap: Heatmap;
  lastRequestKey: string | null;
  numTiles: number;
}

export const INITIAL_STATE: ImagesMapState = {
  heatmapResult: toPending(),
  lastHeatmap: { points: [] },
  lastRequestKey: null,
  numTiles: 0,
};

export interface LoadTilesRequest {
  tileIds: TileId[];
  albumId?: string;
  includeSubAlbums?: boolean;
  earliestDateTaken?: Date;
  latestDateTaken?: Date;
  locationRange?: ListMediaItemsLocationRange;
}

export const DEFAULT_DELAY_BETWEEN_PAGES = 150;

export const MAX_CONCURRENCY = 4;

@Injectable()
export class ImagesMapStore extends ComponentStore<ImagesMapState> {
  private webApiService = inject(WebApiService);
  private store = inject(Store);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly heatmapResult = this.selectSignal((state) => state.heatmapResult);

  readonly heatmap = this.selectSignal((state) => state.lastHeatmap);

  readonly numTiles = this.selectSignal((state) => state.numTiles);

  readonly loadTiles = this.effect<LoadTilesRequest>((request$) =>
    request$.pipe(
      withLatestFrom(this.state$),
      filter(
        ([request, state]) =>
          buildRequestKey(request) !== state.lastRequestKey ||
          hasFailed(state.heatmapResult),
      ),
      switchMap(([request]) => {
        const requestKey = buildRequestKey(request);
        return this.store.select(authState.selectAuthToken).pipe(
          switchMap((accessToken) => {
            this.patchState({
              heatmapResult: toPending(),
              lastRequestKey: requestKey,
              numTiles: request.tileIds.length,
            });

            const apiRequests: GetHeatmapRequest[] = request.tileIds.map(
              (tileId) => ({
                x: tileId.x,
                y: tileId.y,
                z: tileId.z,
                albumId: request.albumId,
                includeSubAlbums: request.includeSubAlbums,
                earliestDateTaken: request.earliestDateTaken,
                latestDateTaken: request.latestDateTaken,
                locationRange: request.locationRange,
              }),
            );

            return from(apiRequests)
              .pipe(
                mergeMap(
                  (apiRequest) =>
                    this.webApiService.getHeatmap(accessToken, apiRequest),
                  MAX_CONCURRENCY,
                ),
                toArray(),
                map((results) =>
                  combineResults(results, (heatmaps) => heatmaps),
                ),
              )
              .pipe(
                tap((result: Result<Heatmap[]>) => {
                  const heatmapResult = mapResult(result, (heatmaps) => ({
                    points: heatmaps.map((h) => h.points).flat(),
                  }));
                  this.patchState((state) => ({
                    heatmapResult,
                    lastHeatmap: takeSuccessfulDataOrElse(
                      heatmapResult,
                      state.lastHeatmap,
                    ),
                  }));
                }),
              );
          }),
        );
      }),
    ),
  );
}

function buildRequestKey(request: LoadTilesRequest): string {
  const tileKeys = request.tileIds
    .map((tile) => `${tile.x}/${tile.y}/${tile.z}`)
    .sort();
  return JSON.stringify({
    tileKeys,
    albumId: request.albumId,
    includeSubAlbums: request.includeSubAlbums,
    earliestDateTaken: request.earliestDateTaken,
    latestDateTaken: request.latestDateTaken,
    locationRange: request.locationRange,
  });
}
