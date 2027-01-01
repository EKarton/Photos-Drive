import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { EMPTY, merge } from 'rxjs';
import { mergeMap, tap, withLatestFrom } from 'rxjs/operators';

import { authState } from '../../auth/store';
import { Result, toPending } from '../../shared/results/results';
import {
  GetMediaItemUrlsResponse,
  MediaItem,
  MediaItemDetailsApiResponse,
  MediaItemUrls,
} from '../services/web-api/types/media-item';
import { WebApiService } from '../services/web-api/web-api.service';

/** The loaded details state for a single media item in the viewer. */
export interface MediaViewerItemState {
  mediaItemResult: Result<MediaItem>;
  mediaItemUrlsResult: Result<MediaItemUrls>;
}

/** The initial state for a single media item entry. */
export const INITIAL_ITEM_STATE: MediaViewerItemState = {
  mediaItemResult: toPending(),
  mediaItemUrlsResult: toPending(),
};

/** The state definition for {@code MediaViewerStore} */
export interface MediaViewerState {
  items: Record<string, MediaViewerItemState>;
}

/** The initial state for the {@code MediaViewerStore} */
export const INITIAL_STATE: MediaViewerState = {
  items: {},
};

/** A component store for the {@code MediaViewerComponent} */
@Injectable()
export class MediaViewerStore extends ComponentStore<MediaViewerState> {
  private readonly webApiService = inject(WebApiService);
  private readonly store = inject(Store);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly items = this.selectSignal((state) => state.items);

  readonly loadDetails = this.effect<string>((mediaItemId$) =>
    mediaItemId$.pipe(
      withLatestFrom(this.state$, this.store.select(authState.selectAuthToken)),
      mergeMap(([mediaItemId, state, accessToken]) => {
        if (state.items[mediaItemId]) {
          return EMPTY;
        }

        this.initItem(mediaItemId);

        return merge(
          this.webApiService
            .getMediaItem(accessToken, mediaItemId)
            .pipe(
              tap((mediaItemResult) =>
                this.setMediaItemResult({ mediaItemId, mediaItemResult }),
              ),
            ),
          this.webApiService.getMediaItemUrls(accessToken, mediaItemId).pipe(
            tap((mediaItemUrlsResult) =>
              this.setMediaItemUrlsResult({
                mediaItemId,
                mediaItemUrlsResult,
              }),
            ),
          ),
        );
      }),
    ),
  );

  private readonly initItem = this.updater(
    (state: MediaViewerState, mediaItemId: string): MediaViewerState => ({
      ...state,
      items: {
        ...state.items,
        [mediaItemId]: INITIAL_ITEM_STATE,
      },
    }),
  );

  private readonly setMediaItemResult = this.updater(
    (
      state: MediaViewerState,
      {
        mediaItemId,
        mediaItemResult,
      }: {
        mediaItemId: string;
        mediaItemResult: Result<MediaItemDetailsApiResponse>;
      },
    ): MediaViewerState => ({
      ...state,
      items: {
        ...state.items,
        [mediaItemId]: {
          ...state.items[mediaItemId],
          mediaItemResult,
        },
      },
    }),
  );

  private readonly setMediaItemUrlsResult = this.updater(
    (
      state: MediaViewerState,
      {
        mediaItemId,
        mediaItemUrlsResult,
      }: {
        mediaItemId: string;
        mediaItemUrlsResult: Result<GetMediaItemUrlsResponse>;
      },
    ): MediaViewerState => ({
      ...state,
      items: {
        ...state.items,
        [mediaItemId]: {
          ...state.items[mediaItemId],
          mediaItemUrlsResult,
        },
      },
    }),
  );
}
