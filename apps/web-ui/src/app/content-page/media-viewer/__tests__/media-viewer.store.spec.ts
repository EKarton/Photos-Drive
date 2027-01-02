import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../auth/store';
import { toFailure, toSuccess } from '../../../shared/results/results';
import {
  GetGPhotosMediaItemDetailsResponse,
  GPhotosMediaItem,
} from '../../services/web-api/types/gphotos-media-item';
import {
  MediaItem,
  MediaItemDetailsApiResponse,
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

  const fakeGPhotosDetails1: GPhotosMediaItem = {
    baseUrl: 'http://www.google.com/photos/1',
    mimeType: 'image/png',
    mediaMetadata: {
      creationTime: '',
      width: '200',
      height: '300',
    },
  };

  const fakeGPhotosDetails2: GPhotosMediaItem = {
    baseUrl: 'http://www.google.com/photos/2',
    mimeType: 'image/png',
    mediaMetadata: {
      creationTime: '',
      width: '400',
      height: '300',
    },
  };

  beforeEach(() => {
    const webApiSpy = jasmine.createSpyObj('WebApiService', [
      'getMediaItem',
      'getGPhotosMediaItem',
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

  it('should load media and gPhotos item details successfully for multiple items', () => {
    webApiService.getMediaItem.and.callFake((_, id) =>
      of(
        toSuccess(
          id === fakeMediaItemId1
            ? fakeMediaItemDetails1
            : fakeMediaItemDetails2,
        ),
      ),
    );
    webApiService.getGPhotosMediaItem.and.callFake((_, req) =>
      of(
        toSuccess(
          req.gPhotosMediaItemId === fakeMediaItemDetails1.gPhotosMediaItemId
            ? fakeGPhotosDetails1
            : fakeGPhotosDetails2,
        ),
      ),
    );

    store.loadDetails(fakeMediaItemId1);
    store.loadDetails(fakeMediaItemId2);

    expect(store.items()[fakeMediaItemId1]).toEqual({
      mediaItemResult: toSuccess(fakeMediaItemDetails1),
      gMediaItemResult: toSuccess(fakeGPhotosDetails1),
    });
    expect(store.items()[fakeMediaItemId2]).toEqual({
      mediaItemResult: toSuccess(fakeMediaItemDetails2),
      gMediaItemResult: toSuccess(fakeGPhotosDetails2),
    });
    expect(webApiService.getMediaItem).toHaveBeenCalledWith(
      fakeAuthToken,
      fakeMediaItemId1,
    );
    expect(webApiService.getMediaItem).toHaveBeenCalledWith(
      fakeAuthToken,
      fakeMediaItemId2,
    );
    expect(webApiService.getGPhotosMediaItem).toHaveBeenCalledWith(
      fakeAuthToken,
      { gPhotosMediaItemId: 'gPhotosClientId1:gPhotosMediaItem1' },
    );
  });

  it('should not refetch an item that is already loaded or pending', () => {
    webApiService.getMediaItem.and.returnValue(
      of(toSuccess(fakeMediaItemDetails1)),
    );
    webApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(fakeGPhotosDetails1)),
    );

    store.loadDetails(fakeMediaItemId1);
    store.loadDetails(fakeMediaItemId1);

    expect(webApiService.getMediaItem).toHaveBeenCalledTimes(1);
    expect(webApiService.getGPhotosMediaItem).toHaveBeenCalledTimes(1);
  });

  it('should propagate error when first API call fails', () => {
    const error = new Error('API fail');
    webApiService.getMediaItem.and.returnValue(
      of(toFailure<MediaItemDetailsApiResponse>(error)),
    );

    store.loadDetails(fakeMediaItemId1);

    expect(store.items()[fakeMediaItemId1]).toEqual({
      mediaItemResult: toFailure(error),
      gMediaItemResult: toFailure(error),
    });
    expect(webApiService.getGPhotosMediaItem).not.toHaveBeenCalled();
  });

  it('should handle error when second API call fails', () => {
    const error = new Error('gPhotos fail');
    webApiService.getMediaItem.and.returnValue(
      of(toSuccess(fakeMediaItemDetails1)),
    );
    webApiService.getGPhotosMediaItem.and.returnValue(
      of(toFailure<GetGPhotosMediaItemDetailsResponse>(error)),
    );

    store.loadDetails(fakeMediaItemId1);

    expect(store.items()[fakeMediaItemId1]).toEqual({
      mediaItemResult: toSuccess(fakeMediaItemDetails1),
      gMediaItemResult: toFailure(error),
    });
  });
});
