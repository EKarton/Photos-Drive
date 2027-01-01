import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { switchMap, tap } from 'rxjs/operators';

import { authState } from '../../../../../auth/store';
import { Result, toPending } from '../../../../../shared/results/results';
import { switchMapResultToResultRxJs } from '../../../../../shared/results/rxjs/switchMapResultToResultRxJs';
import { getStorageMediaItemId } from '../../../../services/web-api/types/media-item';
import { StorageMediaItemDetails } from '../../../../services/web-api/types/storage-media-item';
import { WebApiService } from '../../../../services/web-api/web-api.service';

/** State definition for {@code ImageMapMarkerStore}. */
export interface ImageMapMarkerState {
  storageMediaItem: Result<StorageMediaItemDetails>;
}

/** Initial state for {@code ImageMarkerStore}. */
export const INITIAL_STATE: ImageMapMarkerState = {
  storageMediaItem: toPending(),
};

/** Component store for {@code ImageMapMarkerComponent}. */
@Injectable()
export class ImageMapMarkerStore extends ComponentStore<ImageMapMarkerState> {
  private webApiService = inject(WebApiService);
  private store = inject(Store);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly storageMediaItem = this.selectSignal(
    (state) => state.storageMediaItem,
  );

  readonly loadStorageMediaItem = this.effect<string>((mediaItemId$) =>
    mediaItemId$.pipe(
      switchMap((mediaItemId) => {
        this.patchState({
          ...INITIAL_STATE,
        });

        return this.store.select(authState.selectAuthToken).pipe(
          switchMap((accessToken) => {
            return this.webApiService
              .getMediaItem(accessToken, mediaItemId)
              .pipe(
                switchMapResultToResultRxJs((mediaItem) => {
                  return this.webApiService.getStorageMediaItem(accessToken, {
                    storageMediaItemId: getStorageMediaItemId(mediaItem),
                  });
                }),
              )
              .pipe(
                tap((response) => {
                  this.patchState({
                    storageMediaItem: response,
                  });
                }),
              );
          }),
        );
      }),
    ),
  );
}
