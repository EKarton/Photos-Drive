import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../auth/store';
import { toFailure, toSuccess } from '../../../shared/results/results';
import {
  GetMediaItemUrlsResponse,
  MediaItem,
  MediaItemDetailsApiResponse,
  MediaItemUrls,
} from '../../services/web-api/types/media-item';
import { WebApiService } from '../../services/web-api/web-api.service';
import { INITIAL_STATE, MediaViewerStore } from '../media-viewer.store';

describe('MediaViewerStore', () => {
  let store: MediaViewerStore;
  let webApiService: jasmine.SpyObj<WebApiService>;

  const fakeAuthToken = 'test-token';
  const fakeMediaItemId1 = 'item-123';
  const fakeMediaItemId2 = 'item-456';
  const fakeMediaItemDetails1: MediaItem = {
    id: fakeMediaItemId1,
    fileName: 'dog.png',
    hashCode: '1234',
    location: {
      latitude: 123,
      longitude: 456,
    },
    gPhotosMediaItemId: 'gPhotosClientId1:gPhotosMediaItem1',
    width: 200,
    height: 300,
    dateTaken: new Date('2024-05-27T13:17:46.000Z'),
    mimeType: 'image/png',
  };

  const fakeMediaItemDetails2: MediaItem = {
    id: fakeMediaItemId2,
    fileName: 'cat.png',
    hashCode: '5678',
    gPhotosMediaItemId: 'gPhotosClientId1:gPhotosMediaItem2',
    width: 400,
    height: 300,
    dateTaken: new Date('2024-05-28T13:17:46.000Z'),
    mimeType: 'image/png',
  };

  const fakeMediaItemUrls1: MediaItemUrls = {
    thumbnailUrl: 'http://www.google.com/photos/1',
    fullUrl: 'http://www.google.com/photos/1=w200-h300',
    downloadUrl: 'http://www.google.com/photos/1=d',
  };

  const fakeMediaItemUrls2: MediaItemUrls = {
    thumbnailUrl: 'http://www.google.com/photos/2',
    fullUrl: 'http://www.google.com/photos/2=w400-h300',
    downloadUrl: 'http://www.google.com/photos/2=d',
  };

  beforeEach(() => {
    const webApiSpy = jasmine.createSpyObj('WebApiService', [
      'getMediaItem',
      'getMediaItemUrls',
    ]);

    TestBed.configureTestingModule({
      providers: [
        MediaViewerStore,
        provideMockStore({
          selectors: [
            {
              selector: authState.selectAuthToken,
              value: fakeAuthToken,
            },
          ],
        }),
        { provide: WebApiService, useValue: webApiSpy },
      ],
    });

    store = TestBed.inject(MediaViewerStore);
    webApiService = TestBed.inject(
      WebApiService,
    ) as jasmine.SpyObj<WebApiService>;
  });

  it('should initialize with empty items map', () => {
    expect(store.items()).toEqual(INITIAL_STATE.items);
  });

  it('should load media item details and URLs in parallel for multiple items', () => {
    webApiService.getMediaItem.and.callFake((_, id) =>
      of(
        toSuccess(
          id === fakeMediaItemId1
            ? fakeMediaItemDetails1
            : fakeMediaItemDetails2,
        ),
      ),
    );
    webApiService.getMediaItemUrls.and.callFake((_, id) =>
      of(
        toSuccess(
          id === fakeMediaItemId1 ? fakeMediaItemUrls1 : fakeMediaItemUrls2,
        ),
      ),
    );

    store.loadDetails(fakeMediaItemId1);
    store.loadDetails(fakeMediaItemId2);

    expect(store.items()[fakeMediaItemId1]).toEqual({
      mediaItemResult: toSuccess(fakeMediaItemDetails1),
      mediaItemUrlsResult: toSuccess(fakeMediaItemUrls1),
    });
    expect(store.items()[fakeMediaItemId2]).toEqual({
      mediaItemResult: toSuccess(fakeMediaItemDetails2),
      mediaItemUrlsResult: toSuccess(fakeMediaItemUrls2),
    });
    expect(webApiService.getMediaItem).toHaveBeenCalledWith(
      fakeAuthToken,
      fakeMediaItemId1,
    );
    expect(webApiService.getMediaItem).toHaveBeenCalledWith(
      fakeAuthToken,
      fakeMediaItemId2,
    );
    expect(webApiService.getMediaItemUrls).toHaveBeenCalledWith(
      fakeAuthToken,
      fakeMediaItemId1,
    );
    expect(webApiService.getMediaItemUrls).toHaveBeenCalledWith(
      fakeAuthToken,
      fakeMediaItemId2,
    );
  });

  it('should not refetch an item that is already loaded or pending', () => {
    webApiService.getMediaItem.and.returnValue(
      of(toSuccess(fakeMediaItemDetails1)),
    );
    webApiService.getMediaItemUrls.and.returnValue(
      of(toSuccess(fakeMediaItemUrls1)),
    );

    store.loadDetails(fakeMediaItemId1);
    store.loadDetails(fakeMediaItemId1);

    expect(webApiService.getMediaItem).toHaveBeenCalledTimes(1);
    expect(webApiService.getMediaItemUrls).toHaveBeenCalledTimes(1);
  });

  it('should handle error when getMediaItem fails', () => {
    const error = new Error('API fail');
    webApiService.getMediaItem.and.returnValue(
      of(toFailure<MediaItemDetailsApiResponse>(error)),
    );
    webApiService.getMediaItemUrls.and.returnValue(
      of(toSuccess(fakeMediaItemUrls1)),
    );

    store.loadDetails(fakeMediaItemId1);

    expect(store.items()[fakeMediaItemId1]).toEqual({
      mediaItemResult: toFailure(error),
      mediaItemUrlsResult: toSuccess(fakeMediaItemUrls1),
    });
  });

  it('should handle error when getMediaItemUrls fails', () => {
    const error = new Error('urls fail');
    webApiService.getMediaItem.and.returnValue(
      of(toSuccess(fakeMediaItemDetails1)),
    );
    webApiService.getMediaItemUrls.and.returnValue(
      of(toFailure<GetMediaItemUrlsResponse>(error)),
    );

    store.loadDetails(fakeMediaItemId1);

    expect(store.items()[fakeMediaItemId1]).toEqual({
      mediaItemResult: toSuccess(fakeMediaItemDetails1),
      mediaItemUrlsResult: toFailure(error),
    });
  });
});
