import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../../../auth/store';
import {
  toFailure,
  toPending,
  toSuccess,
} from '../../../../../../shared/results/results';
import {
  GetMediaItemUrlsResponse,
  MediaItemUrls,
} from '../../../../../services/web-api/types/media-item';
import { WebApiService } from '../../../../../services/web-api/web-api.service';
import { ImageMapMarkerStore, INITIAL_STATE } from '../image-map-marker.store';

const MEDIA_ITEM_ID = 'client1:photos1';

const MEDIA_ITEM_URLS: MediaItemUrls = {
  thumbnailUrl: 'http://www.google.com/photos/1',
  fullUrl: 'http://www.google.com/photos/1=w4032-h3024',
  downloadUrl: 'http://www.google.com/photos/1=d',
};

describe('ImageMapMarkerStore', () => {
  let store: ImageMapMarkerStore;
  let webApiService: jasmine.SpyObj<WebApiService>;

  const fakeAuthToken = 'auth-token';

  beforeEach(() => {
    const webApiServiceSpy = jasmine.createSpyObj('WebApiService', [
      'getMediaItemUrls',
    ]);

    TestBed.configureTestingModule({
      providers: [
        ImageMapMarkerStore,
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

    store = TestBed.inject(ImageMapMarkerStore);
    webApiService = TestBed.inject(
      WebApiService,
    ) as jasmine.SpyObj<WebApiService>;
  });

  it('should initialize with pending state', () => {
    webApiService.getMediaItemUrls.and.returnValue(
      of(toPending<GetMediaItemUrlsResponse>()),
    );

    expect(store.mediaItemUrls()).toEqual(INITIAL_STATE.mediaItemUrls);
  });

  it('should load and update state on success', () => {
    webApiService.getMediaItemUrls.and.returnValue(
      of(toSuccess(MEDIA_ITEM_URLS)),
    );

    store.loadMediaItemUrls(MEDIA_ITEM_ID);

    expect(webApiService.getMediaItemUrls).toHaveBeenCalledWith(
      fakeAuthToken,
      MEDIA_ITEM_ID,
    );
    expect(store.mediaItemUrls()).toEqual(toSuccess(MEDIA_ITEM_URLS));
  });

  it('should update state to failure on API error', () => {
    const error = new Error('API failed');
    webApiService.getMediaItemUrls.and.returnValue(
      of(toFailure<GetMediaItemUrlsResponse>(error)),
    );

    store.loadMediaItemUrls(MEDIA_ITEM_ID);

    expect(store.mediaItemUrls()).toEqual(toFailure(error));
  });
});
