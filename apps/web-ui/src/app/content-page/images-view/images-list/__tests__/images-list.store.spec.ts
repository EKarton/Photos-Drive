import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../auth/store';
import {
  toFailure,
  toPending,
  toSuccess,
} from '../../../../shared/results/results';
import {
  ListMediaItemsResponse,
  ListMediaItemsSortByFields,
  ListMediaItemsSortDirection,
} from '../../../services/web-api/types/list-media-items';
import { MediaItem } from '../../../services/web-api/types/media-item';
import { WebApiService } from '../../../services/web-api/web-api.service';
import { ImagesListStore } from '../images-list.store';

describe('ImagesListStore', () => {
  let store: ImagesListStore;
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  const dummyToken = 'mock-token';
  const dummyAlbumId = 'album123';
  const dummyMediaItems: MediaItem[] = [
    {
      id: '1',
      fileName: 'dog.png',
      hashCode: '123',
      gPhotosMediaItemId: 'gMediaItem1',
      width: 200,
      height: 300,
      dateTaken: new Date('2024-05-27T13:17:46.000Z'),
      mimeType: 'image/png',
    },
    {
      id: '2',
      fileName: 'cat.png',
      hashCode: 'xyz',
      gPhotosMediaItemId: 'gMediaItem2',
      width: 200,
      height: 300,
      dateTaken: new Date('2024-05-27T13:17:46.000Z'),
      mimeType: 'image/png',
    },
  ];
  const dummyResponse: ListMediaItemsResponse = {
    mediaItems: dummyMediaItems,
    nextPageToken: 'next123',
  };

  beforeEach(() => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'listMediaItems',
    ]);

    TestBed.configureTestingModule({
      providers: [
        ImagesListStore,
        { provide: WebApiService, useValue: mockWebApiService },
        provideMockStore({
          selectors: [
            {
              selector: authState.selectAuthToken,
              value: dummyToken,
            },
          ],
        }),
      ],
    });

    store = TestBed.inject(ImagesListStore);
  });

  it('should set loading state while initial page is pending', () => {
    mockWebApiService.listMediaItems.and.returnValue(
      of(toPending<ListMediaItemsResponse>()),
    );

    store.loadInitialPage({ albumId: dummyAlbumId });

    expect(store.isLoading()).toBeTrue();
    expect(store.isLoadingMore()).toBeFalse();
    expect(store.hasLoaded()).toBeFalse();
    expect(store.hasMore()).toBeFalse();
    expect(store.error()).toBeUndefined();
    expect(store.mediaItems()).toEqual([]);
  });

  it('should load initial page successfully with filter params', () => {
    mockWebApiService.listMediaItems.and.returnValue(
      of(toSuccess(dummyResponse)),
    );
    const earliestDateTaken = new Date('2025-01-01T00:00:00.000Z');
    const latestDateTaken = new Date('2025-12-31T23:59:59.000Z');
    const locationRange = { latitude: 37.77, longitude: -122.41, range: 5000 };

    store.loadInitialPage({
      albumId: dummyAlbumId,
      includeSubAlbums: true,
      earliestDateTaken,
      latestDateTaken,
      locationRange,
      sortBy: {
        field: ListMediaItemsSortByFields.DATE_TAKEN,
        direction: ListMediaItemsSortDirection.ASCENDING,
      },
    });

    expect(mockWebApiService.listMediaItems).toHaveBeenCalledWith(dummyToken, {
      albumId: dummyAlbumId,
      includeSubAlbums: true,
      earliestDateTaken,
      latestDateTaken,
      locationRange,
      sortBy: {
        field: ListMediaItemsSortByFields.DATE_TAKEN,
        direction: ListMediaItemsSortDirection.ASCENDING,
      },
      pageSize: undefined,
      pageToken: undefined,
    });
    expect(store.mediaItems()).toEqual(dummyMediaItems);
    expect(store.isLoading()).toBeFalse();
    expect(store.isLoadingMore()).toBeFalse();
    expect(store.hasLoaded()).toBeTrue();
    expect(store.hasMore()).toBeTrue();
    expect(store.error()).toBeUndefined();
  });

  it('should set error state on failed initial load', () => {
    const apiError = new Error('API error');
    mockWebApiService.listMediaItems.and.returnValue(
      of(toFailure<ListMediaItemsResponse>(apiError)),
    );

    store.loadInitialPage({
      albumId: dummyAlbumId,
      sortBy: {
        field: ListMediaItemsSortByFields.DATE_TAKEN,
        direction: ListMediaItemsSortDirection.ASCENDING,
      },
    });

    expect(store.mediaItems()).toEqual([]);
    expect(store.isLoading()).toBeFalse();
    expect(store.hasLoaded()).toBeTrue();
    expect(store.error()).toEqual(apiError);
  });

  it('should append media items on load more and preserve filter params', () => {
    const firstPage: ListMediaItemsResponse = {
      mediaItems: dummyMediaItems,
      nextPageToken: 'next123',
    };

    const secondPage: ListMediaItemsResponse = {
      mediaItems: [
        {
          id: '3',
          fileName: 'lizard.png',
          hashCode: 'wasd',
          gPhotosMediaItemId: 'gMediaItem3',
          width: 200,
          height: 300,
          dateTaken: new Date('2024-05-27T13:17:46.000Z'),
          mimeType: 'image/png',
        },
      ],
      nextPageToken: undefined,
    };

    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(firstPage)));
    store.loadInitialPage({
      albumId: dummyAlbumId,
      includeSubAlbums: true,
      sortBy: {
        field: ListMediaItemsSortByFields.DATE_TAKEN,
        direction: ListMediaItemsSortDirection.ASCENDING,
      },
    });

    mockWebApiService.listMediaItems.and.returnValue(
      of(toPending<ListMediaItemsResponse>()),
    );
    store.loadMoreMediaItems();
    expect(store.mediaItems()).toEqual(dummyMediaItems);
    expect(store.isLoadingMore()).toBeTrue();
    expect(store.hasMore()).toBeTrue();

    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(secondPage)));
    store.loadMoreMediaItems();

    expect(mockWebApiService.listMediaItems).toHaveBeenCalledTimes(3);
    expect(mockWebApiService.listMediaItems).toHaveBeenCalledWith(dummyToken, {
      albumId: dummyAlbumId,
      includeSubAlbums: true,
      earliestDateTaken: undefined,
      latestDateTaken: undefined,
      locationRange: undefined,
      sortBy: {
        field: ListMediaItemsSortByFields.DATE_TAKEN,
        direction: ListMediaItemsSortDirection.ASCENDING,
      },
      pageToken: 'next123',
      pageSize: undefined,
    });
    expect(store.mediaItems()).toEqual([
      ...dummyMediaItems,
      ...secondPage.mediaItems,
    ]);
    expect(store.isLoadingMore()).toBeFalse();
    expect(store.hasMore()).toBeFalse();
    expect(store.error()).toBeUndefined();
  });

  it('should handle errors when loading more media items fail', () => {
    const firstPage: ListMediaItemsResponse = {
      mediaItems: dummyMediaItems,
      nextPageToken: 'next123',
    };
    const loadMoreError = new Error('API Error');

    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(firstPage)));
    store.loadInitialPage({ albumId: dummyAlbumId });

    mockWebApiService.listMediaItems.and.returnValue(
      of(toFailure<ListMediaItemsResponse>(loadMoreError)),
    );
    store.loadMoreMediaItems();

    expect(store.mediaItems()).toEqual([...dummyMediaItems]);
    expect(store.isLoadingMore()).toBeFalse();
    expect(store.hasMore()).toBeTrue();
    expect(store.error()).toEqual(loadMoreError);
  });

  it('should not load more if already at end of list', () => {
    const firstPage: ListMediaItemsResponse = {
      mediaItems: dummyMediaItems,
      nextPageToken: undefined,
    };

    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(firstPage)));
    store.loadInitialPage({
      albumId: dummyAlbumId,
      sortBy: {
        field: ListMediaItemsSortByFields.DATE_TAKEN,
        direction: ListMediaItemsSortDirection.ASCENDING,
      },
    });
    store.loadMoreMediaItems();

    expect(mockWebApiService.listMediaItems).toHaveBeenCalledTimes(1);
    expect(mockWebApiService.listMediaItems).toHaveBeenCalledWith(dummyToken, {
      albumId: dummyAlbumId,
      includeSubAlbums: undefined,
      earliestDateTaken: undefined,
      latestDateTaken: undefined,
      locationRange: undefined,
      sortBy: {
        field: ListMediaItemsSortByFields.DATE_TAKEN,
        direction: ListMediaItemsSortDirection.ASCENDING,
      },
      pageSize: undefined,
      pageToken: undefined,
    });
    expect(store.mediaItems()).toEqual(dummyMediaItems);
  });
});
