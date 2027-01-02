import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { EMPTY } from 'rxjs';
import { mergeMap, tap, withLatestFrom } from 'rxjs/operators';

import { authState } from '../../auth/store';
import { Result, toPending } from '../../shared/results/results';
import { switchMapResultToResultRxJs } from '../../shared/results/rxjs/switchMapResultToResultRxJs';
import {
  GetGPhotosMediaItemDetailsResponse,
  GPhotosMediaItem,
} from '../services/web-api/types/gphotos-media-item';
import {
  MediaItem,
  MediaItemDetailsApiResponse,
} from '../services/web-api/types/media-item';
import { WebApiService } from '../services/web-api/web-api.service';

/** The loaded details state for a single media item in the viewer. */
export interface MediaViewerItemState {
  mediaItemResult: Result<MediaItem>;
  gMediaItemResult: Result<GPhotosMediaItem>;
}

/** The initial state for a single media item entry. */
export const INITIAL_ITEM_STATE: MediaViewerItemState = {
  mediaItemResult: toPending(),
  gMediaItemResult: toPending(),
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
  private readonly store = inject(Store);
  private readonly webApiService = inject(WebApiService);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly items = this.selectSignal((state) => state.items);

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

  private readonly setGMediaItemResult = this.updater(
    (
      state: MediaViewerState,
      {
        mediaItemId,
        gMediaItemResult,
      }: {
        mediaItemId: string;
        gMediaItemResult: Result<GetGPhotosMediaItemDetailsResponse>;
      },
    ): MediaViewerState => ({
      ...state,
      items: {
        ...state.items,
        [mediaItemId]: {
          ...state.items[mediaItemId],
          gMediaItemResult,
        },
      },
    }),
  );

  readonly loadDetails = this.effect<string>((mediaItemId$) =>
    mediaItemId$.pipe(
      withLatestFrom(this.state$, this.store.select(authState.selectAuthToken)),
      mergeMap(([mediaItemId, state, accessToken]) => {
        if (state.items[mediaItemId]) {
          return EMPTY;
        }

        this.initItem(mediaItemId);

        return this.webApiService.getMediaItem(accessToken, mediaItemId).pipe(
          tap((mediaItemResult) =>
            this.setMediaItemResult({ mediaItemId, mediaItemResult }),
          ),
          switchMapResultToResultRxJs((mediaItem) =>
            this.webApiService.getGPhotosMediaItem(accessToken, {
              gPhotosMediaItemId: mediaItem.gPhotosMediaItemId,
            }),
          ),
          tap((gMediaItemResult) =>
            this.setGMediaItemResult({ mediaItemId, gMediaItemResult }),
          ),
        );
      }),
    ),
  );
}
