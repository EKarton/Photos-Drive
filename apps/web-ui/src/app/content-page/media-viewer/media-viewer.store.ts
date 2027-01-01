import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { switchMap, tap } from 'rxjs/operators';

import { authState } from '../../auth/store';
import { Result, toPending } from '../../shared/results/results';
import { switchMapResultToResultRxJs } from '../../shared/results/rxjs/switchMapResultToResultRxJs';
import {
  getStorageMediaItemId,
  MediaItem,
  MediaItemDetailsApiResponse,
} from '../services/web-api/types/media-item';
import {
  GetStorageMediaItemDetailsResponse,
  StorageMediaItemDetails,
} from '../services/web-api/types/storage-media-item';
import { WebApiService } from '../services/web-api/web-api.service';

/** The state definition for {@code MediaViewerStore} */
export interface MediaViewerState {
  mediaItemResult: Result<MediaItem>;
  storageMediaItemResult: Result<StorageMediaItemDetails>;
}

/** The initial state for the {@code MediaViewerStore} */
export const INITIAL_STATE: MediaViewerState = {
  mediaItemResult: toPending(),
  storageMediaItemResult: toPending(),
};

/** A component store for the {@code MediaViewerComponent} */
@Injectable()
export class MediaViewerStore extends ComponentStore<MediaViewerState> {
  private readonly store = inject(Store);
  private readonly webApiService = inject(WebApiService);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly mediaItemResult = this.selectSignal(
    (state) => state.mediaItemResult,
  );
  readonly storageMediaItemResult = this.selectSignal(
    (state) => state.storageMediaItemResult,
  );

  readonly loadDetails = this.effect<string>((mediaItemId$) =>
    mediaItemId$.pipe(
      switchMap((mediaItemId) => {
        this.clearStates();

        return this.store.select(authState.selectAuthToken).pipe(
          switchMap((accessToken) => {
            return this.webApiService
              .getMediaItem(accessToken, mediaItemId)
              .pipe(
                tap((mediaItemResult) =>
                  this.setMediaItemResult(mediaItemResult),
                ),
                switchMapResultToResultRxJs((mediaItem) => {
                  return this.webApiService
                    .getStorageMediaItem(accessToken, {
                      storageMediaItemId: getStorageMediaItemId(mediaItem),
                    })
                    .pipe(
                      tap((storageMediaItemResult) =>
                        this.setStorageMediaItemResult(storageMediaItemResult),
                      ),
                    );
                }),
              );
          }),
        );
      }),
    ),
  );

  private readonly clearStates = this.updater((): MediaViewerState => ({
    ...INITIAL_STATE,
  }));

  private readonly setMediaItemResult = this.updater(
    (
      state: MediaViewerState,
      response: Result<MediaItemDetailsApiResponse>,
    ): MediaViewerState => ({
      ...state,
      mediaItemResult: response,
    }),
  );

  private readonly setStorageMediaItemResult = this.updater(
    (
      state: MediaViewerState,
      response: Result<GetStorageMediaItemDetailsResponse>,
    ): MediaViewerState => ({
      ...state,
      storageMediaItemResult: response,
    }),
  );
}
