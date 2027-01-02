import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { switchMap, tap } from 'rxjs/operators';

import { authState } from '../../../../../auth/store';
import { Result, toPending } from '../../../../../shared/results/results';
import { MediaItemUrls } from '../../../../services/web-api/types/media-item';
import { WebApiService } from '../../../../services/web-api/web-api.service';

/** State definition for {@code ImageMapMarkerStore}. */
export interface ImageMapMarkerState {
  mediaItemUrls: Result<MediaItemUrls>;
}

/** Initial state for {@code ImageMapMarkerStore}. */
export const INITIAL_STATE: ImageMapMarkerState = {
  mediaItemUrls: toPending(),
};

/** Component store for {@code ImageMapMarkerComponent}. */
@Injectable()
export class ImageMapMarkerStore extends ComponentStore<ImageMapMarkerState> {
  private readonly webApiService = inject(WebApiService);
  private readonly store = inject(Store);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly mediaItemUrls = this.selectSignal((state) => state.mediaItemUrls);

  readonly loadMediaItemUrls = this.effect<string>((mediaItemId$) =>
    mediaItemId$.pipe(
      switchMap((mediaItemId) => {
        this.patchState({
          mediaItemUrls: toPending(),
        });

        return this.store.select(authState.selectAuthToken).pipe(
          switchMap((accessToken) =>
            this.webApiService.getMediaItemUrls(accessToken, mediaItemId).pipe(
              tap((response) => {
                this.patchState({
                  mediaItemUrls: response,
                });
              }),
            ),
          ),
        );
      }),
    ),
  );
}
