import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../../auth/store';
import {
  toFailure,
  toPending,
  toSuccess,
} from '../../../../../shared/results/results';
import { Album } from '../../../../services/web-api/types/album';
import {
  ListAlbumsResponse,
  ListAlbumsSortByFields,
  ListAlbumsSortDirection,
} from '../../../../services/web-api/types/list-albums';
import { WebApiService } from '../../../../services/web-api/web-api.service';
import { FOLDER_TREE_PAGE_SIZE, FolderTreeStore } from '../folder-tree.store';

const ROOT_ALBUM: Album = {
  id: 'c1:root',
  albumName: '',
  numChildAlbums: 2,
  numMediaItems: 0,
};

const CHILD_1: Album = {
  id: 'c1:child1',
  albumName: 'Trips',
  parentAlbumId: 'c1:root',
  numChildAlbums: 1,
  numMediaItems: 5,
};

const CHILD_2: Album = {
  id: 'c1:child2',
  albumName: 'Work',
  parentAlbumId: 'c1:root',
  numChildAlbums: 0,
  numMediaItems: 2,
};

describe('FolderTreeStore', () => {
  let store: FolderTreeStore;
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  beforeEach(() => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getAlbum',
      'listAlbums',
    ]);

    TestBed.configureTestingModule({
      providers: [
        FolderTreeStore,
        { provide: WebApiService, useValue: mockWebApiService },
        provideMockStore({
          selectors: [
            { selector: authState.selectAuthToken, value: 'mock-token' },
          ],
        }),
      ],
    });

    store = TestBed.inject(FolderTreeStore);
  });

  it('loads root album once and skips reloading when already succeeded', () => {
    mockWebApiService.getAlbum.and.returnValue(of(toSuccess(ROOT_ALBUM)));

    store.loadRootAlbum();
    expect(store.rootAlbum()).toEqual(toSuccess(ROOT_ALBUM));
    expect(mockWebApiService.getAlbum).toHaveBeenCalledTimes(1);

    // Second call is ignored because root already succeeded
    store.loadRootAlbum();
    expect(mockWebApiService.getAlbum).toHaveBeenCalledTimes(1);
  });

  it('reloads root album if previous load failed', () => {
    mockWebApiService.getAlbum.and.returnValue(
      of(toFailure<Album>(new Error('network'))),
    );
    store.loadRootAlbum();
    expect(store.rootAlbum()?.error).toBeDefined();

    mockWebApiService.getAlbum.and.returnValue(of(toSuccess(ROOT_ALBUM)));
    store.loadRootAlbum();
    expect(store.rootAlbum()).toEqual(toSuccess(ROOT_ALBUM));
    expect(mockWebApiService.getAlbum).toHaveBeenCalledTimes(2);
  });

  it('expands folder, loads paginated children, collapses, and reuses cache on re-expand', () => {
    mockWebApiService.listAlbums.and.callFake((_token, req) => {
      if (!req.pageToken) {
        return of(
          toPending<ListAlbumsResponse>(),
          toSuccess<ListAlbumsResponse>({
            albums: [CHILD_1],
            nextPageToken: 'page2',
          }),
        );
      }
      return of(
        toSuccess<ListAlbumsResponse>({
          albums: [CHILD_2],
          nextPageToken: undefined,
        }),
      );
    });

    store.toggleExpand('c1:root');

    expect(store.expandedIds()).toEqual(['c1:root']);
    expect(store.childrenByParentId()['c1:root']).toEqual(
      toSuccess([CHILD_1, CHILD_2]),
    );
    expect(mockWebApiService.listAlbums).toHaveBeenCalledWith('mock-token', {
      parentAlbumId: 'c1:root',
      pageSize: FOLDER_TREE_PAGE_SIZE,
      sortBy: {
        field: ListAlbumsSortByFields.NAME,
        direction: ListAlbumsSortDirection.ASCENDING,
      },
    });
    expect(mockWebApiService.listAlbums).toHaveBeenCalledTimes(2);

    // Collapse
    store.toggleExpand('c1:root');
    expect(store.expandedIds()).toEqual([]);

    // Re-expand uses cached children without re-fetching
    store.toggleExpand('c1:root');
    expect(store.expandedIds()).toEqual(['c1:root']);
    expect(mockWebApiService.listAlbums).toHaveBeenCalledTimes(2);
  });

  it('handles failed child load and retries when expanded again', () => {
    const error = new Error('load failed');
    mockWebApiService.listAlbums.and.returnValue(
      of(toFailure<ListAlbumsResponse>(error)),
    );

    store.toggleExpand('c1:root');
    expect(store.childrenByParentId()['c1:root']).toEqual(toFailure(error));

    // Collapse then expand again -> retries fetch
    store.toggleExpand('c1:root');
    mockWebApiService.listAlbums.and.returnValue(
      of(toSuccess<ListAlbumsResponse>({ albums: [CHILD_1] })),
    );
    store.toggleExpand('c1:root');

    expect(store.childrenByParentId()['c1:root']).toEqual(toSuccess([CHILD_1]));
  });
});
