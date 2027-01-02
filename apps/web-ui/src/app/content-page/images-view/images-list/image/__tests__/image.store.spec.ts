import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../../auth/store';
import { toFailure, toSuccess } from '../../../../../shared/results/results';
import {
  GetMediaItemUrlsResponse,
  MediaItemUrls,
} from '../../../../services/web-api/types/media-item';
import { WebApiService } from '../../../../services/web-api/web-api.service';
import { ImageStore, INITIAL_STATE } from '../image.store';

describe('ImageStore', () => {
  let store: ImageStore;
  let webApiService: jasmine.SpyObj<WebApiService>;

  const fakeAuthToken = 'auth-token';
  const mediaItemId = 'db1:photo-123';
  const mediaItemUrls: MediaItemUrls = {
    thumbnailUrl: 'http://www.google.com/photos/1',
    fullUrl: 'http://www.google.com/photos/1=w4032-h3024',
    downloadUrl: 'http://www.google.com/photos/1=d',
  };

  beforeEach(() => {
    const webApiServiceSpy = jasmine.createSpyObj('WebApiService', [
      'getMediaItemUrls',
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
    expect(store.mediaItemUrls()).toEqual(INITIAL_STATE.mediaItemUrls);
  });

  it('should load and update state on success', () => {
    webApiService.getMediaItemUrls.and.returnValue(
      of(toSuccess(mediaItemUrls)),
    );

    store.loadMediaItemUrls(mediaItemId);

    expect(webApiService.getMediaItemUrls).toHaveBeenCalledWith(
      fakeAuthToken,
      mediaItemId,
    );
    expect(store.mediaItemUrls()).toEqual(toSuccess(mediaItemUrls));
  });

  it('should update state to failure on API error', () => {
    const error = new Error('API failed');
    webApiService.getMediaItemUrls.and.returnValue(
      of(toFailure<GetMediaItemUrlsResponse>(error)),
    );

    store.loadMediaItemUrls('db1:photo-err');

    expect(store.mediaItemUrls()).toEqual(toFailure(error));
  });

  it('should reset state before each load', () => {
    const secondUrls: MediaItemUrls = {
      thumbnailUrl: 'https://example.com/thumb.jpg',
      fullUrl: 'https://example.com/full.mp4',
      downloadUrl: 'https://example.com/dl.mp4',
    };

    webApiService.getMediaItemUrls.and.returnValues(
      of(toSuccess(mediaItemUrls)),
      of(toSuccess(secondUrls)),
    );

    store.loadMediaItemUrls('1');
    expect(store.mediaItemUrls()).toEqual(toSuccess(mediaItemUrls));

    store.loadMediaItemUrls('2');
    expect(store.mediaItemUrls()).toEqual(toSuccess(secondUrls));
  });
});
