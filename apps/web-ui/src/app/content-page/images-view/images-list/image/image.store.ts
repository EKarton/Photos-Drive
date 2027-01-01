import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { switchMap, tap } from 'rxjs/operators';

import { authState } from '../../../../auth/store';
import { Result, toPending } from '../../../../shared/results/results';
import {
  GetStorageMediaItemDetailsRequest,
  GetStorageMediaItemDetailsResponse,
  StorageMediaItemDetails,
} from '../../../services/web-api/types/storage-media-item';
import { WebApiService } from '../../../services/web-api/web-api.service';

/** State definition for {@code ImageStore}. */
export interface ImageState {
  storageMediaItem: Result<StorageMediaItemDetails>;
}

/** Initial state for {@code ImageStore}. */
export const INITIAL_STATE: ImageState = {
  storageMediaItem: toPending(),
};

/** Component store for {@code ImageComponent}. */
@Injectable()
export class ImageStore extends ComponentStore<ImageState> {
  private webApiService = inject(WebApiService);
  private store = inject(Store);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly storageMediaItem = this.selectSignal(
    (state) => state.storageMediaItem,
  );

  readonly loadStorageMediaItemDetails =
    this.effect<GetStorageMediaItemDetailsRequest>((request$) =>
      request$.pipe(
        switchMap((request) => {
          this.clearStates();

          return this.store.select(authState.selectAuthToken).pipe(
            switchMap((accessToken) => {
              return this.webApiService
                .getStorageMediaItem(accessToken, request)
                .pipe(tap((response) => this.setStorageMediaItem(response)));
            }),
          );
        }),
      ),
    );

  private readonly clearStates = this.updater((): ImageState => ({
    ...INITIAL_STATE,
  }));

  private readonly setStorageMediaItem = this.updater(
    (
      state: ImageState,
      response: Result<GetStorageMediaItemDetailsResponse>,
    ): ImageState => ({
      ...state,
      storageMediaItem: response,
    }),
  );
}
