import { inject, Injectable } from '@angular/core';
import { ComponentStore } from '@ngrx/component-store';
import { Store } from '@ngrx/store';
import { EMPTY, expand, mergeMap, switchMap, tap, withLatestFrom } from 'rxjs';

import { authState } from '../../../../auth/store';
import {
  hasFailed,
  hasSucceed,
  isPending,
  Result,
  toPending,
} from '../../../../shared/results/results';
import { combineResults2 } from '../../../../shared/results/utils/combineResults2';
import { mapResult } from '../../../../shared/results/utils/mapResult';
import { Album } from '../../../services/web-api/types/album';
import {
  ListAlbumsRequest,
  ListAlbumsResponse,
  ListAlbumsSortByFields,
  ListAlbumsSortDirection,
} from '../../../services/web-api/types/list-albums';
import { WebApiService } from '../../../services/web-api/web-api.service';

export const FOLDER_TREE_PAGE_SIZE = 50;

export interface FolderTreeState {
  rootAlbum?: Result<Album>;
  childrenByParentId: Record<string, Result<Album[]>>;
  expandedIds: string[];
}

export const INITIAL_STATE: FolderTreeState = {
  rootAlbum: undefined,
  childrenByParentId: {},
  expandedIds: [],
};

@Injectable()
export class FolderTreeStore extends ComponentStore<FolderTreeState> {
  private readonly webApiService = inject(WebApiService);
  private readonly store = inject(Store);

  constructor() {
    super(INITIAL_STATE);
  }

  readonly rootAlbum = this.selectSignal((state) => state.rootAlbum);
  readonly childrenByParentId = this.selectSignal(
    (state) => state.childrenByParentId,
  );
  readonly expandedIds = this.selectSignal((state) => state.expandedIds);

  private readonly setRootAlbum = this.updater(
    (state, result: Result<Album>): FolderTreeState => ({
      ...state,
      rootAlbum: result,
    }),
  );

  private readonly setExpandedIds = this.updater(
    (state, expandedIds: string[]): FolderTreeState => ({
      ...state,
      expandedIds,
    }),
  );

  private readonly setChildrenPending = this.updater(
    (state, parentAlbumId: string): FolderTreeState => ({
      ...state,
      childrenByParentId: {
        ...state.childrenByParentId,
        [parentAlbumId]: toPending(),
      },
    }),
  );

  private readonly appendChildrenResponse = this.updater(
    (
      state,
      {
        parentAlbumId,
        response,
      }: { parentAlbumId: string; response: Result<ListAlbumsResponse> },
    ): FolderTreeState => {
      if (isPending(response)) {
        return state;
      }

      const existing = state.childrenByParentId[parentAlbumId];
      if (!existing || isPending(existing)) {
        return {
          ...state,
          childrenByParentId: {
            ...state.childrenByParentId,
            [parentAlbumId]: mapResult(response, (page) => page.albums),
          },
        };
      }

      return {
        ...state,
        childrenByParentId: {
          ...state.childrenByParentId,
          [parentAlbumId]: combineResults2(existing, response, (prev, cur) => [
            ...prev,
            ...cur.albums,
          ]),
        },
      };
    },
  );

  readonly loadRootAlbum = this.effect<void>((trigger$) =>
    trigger$.pipe(
      withLatestFrom(this.state$),
      switchMap(([, state]) => {
        if (state.rootAlbum && !hasFailed(state.rootAlbum)) {
          return EMPTY;
        }

        this.setRootAlbum(toPending());
        return this.store
          .select(authState.selectAuthToken)
          .pipe(
            switchMap((accessToken) =>
              this.webApiService
                .getAlbum(accessToken, 'root')
                .pipe(tap((result) => this.setRootAlbum(result))),
            ),
          );
      }),
    ),
  );

  readonly loadChildren = this.effect<string>((parentAlbumId$) =>
    parentAlbumId$.pipe(
      mergeMap((parentAlbumId) => {
        this.setChildrenPending(parentAlbumId);
        return this.store.select(authState.selectAuthToken).pipe(
          switchMap((accessToken) => {
            const baseRequest: ListAlbumsRequest = {
              parentAlbumId,
              pageSize: FOLDER_TREE_PAGE_SIZE,
              sortBy: {
                field: ListAlbumsSortByFields.NAME,
                direction: ListAlbumsSortDirection.ASCENDING,
              },
            };

            return this.webApiService.listAlbums(accessToken, baseRequest).pipe(
              expand((response) => {
                if (!hasSucceed(response) || !response.data!.nextPageToken) {
                  return EMPTY;
                }

                return this.webApiService.listAlbums(accessToken, {
                  ...baseRequest,
                  pageToken: response.data!.nextPageToken,
                });
              }),
              tap((response) =>
                this.appendChildrenResponse({ parentAlbumId, response }),
              ),
            );
          }),
        );
      }),
    ),
  );

  toggleExpand(albumId: string): void {
    const state = this.get();
    const isCurrentlyExpanded = state.expandedIds.includes(albumId);
    if (isCurrentlyExpanded) {
      this.setExpandedIds(state.expandedIds.filter((id) => id !== albumId));
      return;
    }

    this.setExpandedIds([...state.expandedIds, albumId]);
    const existing = state.childrenByParentId[albumId];
    if (!existing || hasFailed(existing)) {
      this.loadChildren(albumId);
    }
  }
}
