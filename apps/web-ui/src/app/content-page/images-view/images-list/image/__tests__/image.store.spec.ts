import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../../auth/store';
import { toFailure, toSuccess } from '../../../../../shared/results/results';
import {
  GetStorageMediaItemDetailsResponse,
  StorageMediaItemDetails,
} from '../../../../services/web-api/types/storage-media-item';
import { WebApiService } from '../../../../services/web-api/web-api.service';
import { ImageStore, INITIAL_STATE } from '../image.store';

describe('ImageStore', () => {
  let store: ImageStore;
  let webApiService: jasmine.SpyObj<WebApiService>;

  const fakeAuthToken = 'auth-token';
  const storageId = 'photo-123';
  const storageMediaItem: StorageMediaItemDetails = {
    thumbnailUrl: 'http://www.google.com/photos/1',
    fullUrl: 'http://www.google.com/photos/1=w4032-h3024',
    downloadUrl: 'http://www.google.com/photos/1=d',
    mimeType: 'image/jpeg',
    width: 4032,
    height: 3024,
  };

  beforeEach(() => {
    const webApiServiceSpy = jasmine.createSpyObj('WebApiService', [
      'getStorageMediaItem',
    ]);

    TestBed.configureTestingModule({
      providers: [
        ImageStore,
        provideMockStore({
          selectors: [
            {
              selector: authState.selectAuthToken,
              value: fakeAuthToken,
            },
          ],
        }),
        { provide: WebApiService, useValue: webApiServiceSpy },
      ],
    });

    store = TestBed.inject(ImageStore);
    webApiService = TestBed.inject(
      WebApiService,
    ) as jasmine.SpyObj<WebApiService>;
  });

  it('should initialize with pending state', () => {
    expect(store.storageMediaItem()).toEqual(INITIAL_STATE.storageMediaItem);
  });

  it('should load and update state on success', () => {
    webApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(storageMediaItem)),
    );

    store.loadStorageMediaItemDetails({
      storageMediaItemId: storageId,
    });

    expect(webApiService.getStorageMediaItem).toHaveBeenCalledWith(
      fakeAuthToken,
      { storageMediaItemId: storageId },
    );

    expect(store.storageMediaItem()).toEqual(toSuccess(storageMediaItem));
  });

  it('should update state to failure on API error', () => {
    const error = new Error('API failed');
    webApiService.getStorageMediaItem.and.returnValue(
      of(toFailure<GetStorageMediaItemDetailsResponse>(error)),
    );

    store.loadStorageMediaItemDetails({
      storageMediaItemId: 'cld1:image:pd_1',
    });

    expect(store.storageMediaItem()).toEqual(toFailure(error));
  });

  it('should reset state before each load', () => {
    const secondImage: StorageMediaItemDetails = {
      thumbnailUrl: 'https://res.cloudinary.com/demo/thumb.jpg',
      fullUrl: 'https://res.cloudinary.com/demo/full.mp4',
      downloadUrl: 'https://res.cloudinary.com/demo/dl.mp4',
      mimeType: 'video/mp4',
    };

    webApiService.getStorageMediaItem.and.returnValues(
      of(toSuccess(storageMediaItem)),
      of(toSuccess(secondImage)),
    );

    store.loadStorageMediaItemDetails({
      storageMediaItemId: '1',
    });
    expect(store.storageMediaItem()).toEqual(toSuccess(storageMediaItem));

    store.loadStorageMediaItemDetails({
      storageMediaItemId: '2',
    });
    expect(store.storageMediaItem()).toEqual(toSuccess(secondImage));
  });
});
