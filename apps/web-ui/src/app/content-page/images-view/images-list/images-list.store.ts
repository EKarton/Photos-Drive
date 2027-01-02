import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { EMPTY, startWith, switchMap, tap, withLatestFrom } from 'rxjs';

import { authState } from '../../../auth/store';
import {
  hasFailed,
  isPending,
  Result,
  toPending,
} from '../../../shared/results/results';
import {
  ListMediaItemsLocationRange,
  ListMediaItemsRequest,
  ListMediaItemsResponse,
  ListMediaItemsSortBy,
} from '../../services/web-api/types/list-media-items';
import { MediaItem } from '../../services/web-api/types/media-item';
import { WebApiService } from '../../services/web-api/web-api.service';

export interface ImagesListState {
  albumId?: string;
  includeSubAlbums?: boolean;
  earliestDateTaken?: Date;
  latestDateTaken?: Date;
  locationRange?: ListMediaItemsLocationRange;
  mediaItems: MediaItem[];
  nextPageToken?: string;
  isAtEndOfList: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasLoaded: boolean;
  error?: Error;
  pageSize?: number;
  sortBy?: ListMediaItemsSortBy;
}

export const INITIAL_STATE: ImagesListState = {
  albumId: undefined,
  includeSubAlbums: undefined,
  earliestDateTaken: undefined,
  latestDateTaken: undefined,
  locationRange: undefined,
  mediaItems: [],
  nextPageToken: undefined,
  isAtEndOfList: false,
  isLoading: false,
  isLoadingMore: false,
  hasLoaded: false,
  error: undefined,
  pageSize: undefined,
  sortBy: undefined,
};

export interface LoadInitialPageRequest {
  albumId?: string;
  includeSubAlbums?: boolean;
  earliestDateTaken?: Date;
  latestDateTaken?: Date;
  locationRange?: ListMediaItemsLocationRange;
  pageSize?: number;
  sortBy?: ListMediaItemsSortBy;
}

@Injectable()
export class ImagesListStore extends ComponentStore<ImagesListState> {
  private webApiService = inject(WebApiService);
  private store = inject(Store);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly mediaItems = this.selectSignal((state) => state.mediaItems);
  readonly isLoading = this.selectSignal((state) => state.isLoading);
  readonly isLoadingMore = this.selectSignal((state) => state.isLoadingMore);
  readonly hasLoaded = this.selectSignal((state) => state.hasLoaded);
  readonly hasMore = this.selectSignal(
    (state) => state.hasLoaded && !state.isAtEndOfList,
  );
  readonly error = this.selectSignal((state) => state.error);

  private readonly setNewPage = this.updater(
    (
      _: ImagesListState,
      {
        request,
        response,
      }: {
        request: ListMediaItemsRequest;
        response: Result<ListMediaItemsResponse>;
      },
    ): ImagesListState => {
      if (isPending(response)) {
        return {
          albumId: request.albumId,
          includeSubAlbums: request.includeSubAlbums,
          earliestDateTaken: request.earliestDateTaken,
          latestDateTaken: request.latestDateTaken,
          locationRange: request.locationRange,
          mediaItems: [],
          nextPageToken: undefined,
          isAtEndOfList: false,
          isLoading: true,
          isLoadingMore: false,
          hasLoaded: false,
          error: undefined,
          pageSize: request.pageSize,
          sortBy: request.sortBy,
        };
      }

      if (hasFailed(response)) {
        return {
          albumId: request.albumId,
          includeSubAlbums: request.includeSubAlbums,
          earliestDateTaken: request.earliestDateTaken,
          latestDateTaken: request.latestDateTaken,
          locationRange: request.locationRange,
          mediaItems: [],
          nextPageToken: undefined,
          isAtEndOfList: true,
          isLoading: false,
          isLoadingMore: false,
          hasLoaded: true,
          error: response.error,
          pageSize: request.pageSize,
          sortBy: request.sortBy,
        };
      }

      const newPage = response.data!;
      return {
        albumId: request.albumId,
        includeSubAlbums: request.includeSubAlbums,
        earliestDateTaken: request.earliestDateTaken,
        latestDateTaken: request.latestDateTaken,
        locationRange: request.locationRange,
        mediaItems: newPage.mediaItems,
        nextPageToken: newPage.nextPageToken,
        isAtEndOfList: newPage.nextPageToken === undefined,
        isLoading: false,
        isLoadingMore: false,
        hasLoaded: true,
        error: undefined,
        pageSize: request.pageSize,
        sortBy: request.sortBy,
      };
    },
  );

  private readonly appendMediaItems = this.updater(
    (
      state: ImagesListState,
      response: Result<ListMediaItemsResponse>,
    ): ImagesListState => {
      if (isPending(response)) {
        return { ...state, isLoadingMore: true, error: undefined };
      }

      if (hasFailed(response)) {
        return { ...state, isLoadingMore: false, error: response.error };
      }

      const newPage = response.data!;
      return {
        ...state,
        mediaItems: state.mediaItems.concat(...newPage.mediaItems),
        nextPageToken: newPage.nextPageToken,
        isAtEndOfList: newPage.nextPageToken === undefined,
        isLoadingMore: false,
        error: undefined,
      };
    },
  );

  readonly loadInitialPage = this.effect<LoadInitialPageRequest>((request$) =>
    request$.pipe(
      switchMap((request) => {
        return this.store.select(authState.selectAuthToken).pipe(
          switchMap((accessToken) => {
            const apiRequest: ListMediaItemsRequest = {
              albumId: request.albumId,
              includeSubAlbums: request.includeSubAlbums,
              earliestDateTaken: request.earliestDateTaken,
              latestDateTaken: request.latestDateTaken,
              locationRange: request.locationRange,
              pageSize: request.pageSize,
              sortBy: request.sortBy,
              pageToken: undefined,
            };
            return this.webApiService
              .listMediaItems(accessToken, apiRequest)
              .pipe(
                tap((response) =>
                  this.setNewPage({ request: apiRequest, response }),
                ),
              );
          }),
        );
      }),
    ),
  );

  readonly loadMoreMediaItems = this.effect((request$) =>
    request$.pipe(
      withLatestFrom(this.state$),
      switchMap(([, state]) => {
        if (state.isAtEndOfList) {
          return EMPTY;
        }

        return this.store.select(authState.selectAuthToken).pipe(
          switchMap((accessToken) => {
            const apiRequest: ListMediaItemsRequest = {
              albumId: state.albumId,
              includeSubAlbums: state.includeSubAlbums,
              earliestDateTaken: state.earliestDateTaken,
              latestDateTaken: state.latestDateTaken,
              locationRange: state.locationRange,
              pageSize: state.pageSize,
              sortBy: state.sortBy,
              pageToken: state.nextPageToken,
            };
            return this.webApiService
              .listMediaItems(accessToken, apiRequest)
              .pipe(
                startWith(toPending<ListMediaItemsResponse>()),
                tap((response) => this.appendMediaItems(response)),
              );
          }),
        );
      }),
    ),
  );
}
