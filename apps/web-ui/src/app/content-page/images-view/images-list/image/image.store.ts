import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { switchMap, tap } from 'rxjs/operators';

import { authState } from '../../../../auth/store';
import { Result, toPending } from '../../../../shared/results/results';
import {
  GetMediaItemUrlsResponse,
  MediaItemUrls,
} from '../../../services/web-api/types/media-item';
import { WebApiService } from '../../../services/web-api/web-api.service';

/** State definition for {@code ImageStore}. */
export interface ImageState {
  mediaItemUrls: Result<MediaItemUrls>;
}

/** Initial state for {@code ImageStore}. */
export const INITIAL_STATE: ImageState = {
  mediaItemUrls: toPending(),
};

/** Component store for {@code ImageComponent}. */
@Injectable()
export class ImageStore extends ComponentStore<ImageState> {
  private readonly store = inject(Store);
  private readonly webApiService = inject(WebApiService);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly mediaItemUrls = this.selectSignal((state) => state.mediaItemUrls);

  readonly loadMediaItemUrls = this.effect<string>((mediaItemId$) =>
    mediaItemId$.pipe(
      switchMap((mediaItemId) => {
        this.clearStates();

        return this.store
          .select(authState.selectAuthToken)
          .pipe(
            switchMap((accessToken) =>
              this.webApiService
                .getMediaItemUrls(accessToken, mediaItemId)
                .pipe(tap((response) => this.setMediaItemUrls(response))),
            ),
          );
      }),
    ),
  );

  private readonly clearStates = this.updater((): ImageState => ({
    ...INITIAL_STATE,
  }));

  private readonly setMediaItemUrls = this.updater(
    (
      state: ImageState,
      response: Result<GetMediaItemUrlsResponse>,
    ): ImageState => ({
      ...state,
      mediaItemUrls: response,
    }),
  );
}
