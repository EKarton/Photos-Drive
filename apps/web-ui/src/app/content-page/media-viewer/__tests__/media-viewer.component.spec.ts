import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { NAVIGATOR } from '../../../app.tokens';
import { authState } from '../../../auth/store';
import { toPending, toSuccess } from '../../../shared/results/results';
import {
  MediaItem,
  MediaItemDetailsApiResponse,
} from '../../services/web-api/types/media-item';
import {
  GetStorageMediaItemDetailsResponse,
  StorageMediaItemDetails,
} from '../../services/web-api/types/storage-media-item';
import { WebApiService } from '../../services/web-api/web-api.service';
import { dialogsActions, dialogsState } from '../../store/dialogs';
import { MediaViewerComponent } from '../media-viewer.component';
import { MediaViewerRequest } from '../media-viewer.request';

const MEDIA_ITEM_IMAGE: MediaItem = {
  id: 'mediaItem1',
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

const STORAGE_MEDIA_ITEM_IMAGE: StorageMediaItemDetails = {
  thumbnailUrl: 'http://www.google.com/photos/1',
  fullUrl: 'http://www.google.com/photos/1=w200-h300',
  downloadUrl: 'http://www.google.com/photos/1=d',
  mimeType: 'image/png',
  width: 200,
  height: 300,
};

const MEDIA_ITEM_VIDEO: MediaItem = {
  id: 'mediaItem2',
  fileName: 'dog.mp4',
  hashCode: '1234',
  location: {
    latitude: 123,
    longitude: 456,
  },
  gPhotosMediaItemId: 'gPhotosClientId1:gPhotosMediaItem2',
  width: 200,
  height: 300,
  dateTaken: new Date('2024-05-27T13:17:46.000Z'),
  mimeType: 'video/mp4',
};

const STORAGE_MEDIA_ITEM_VIDEO: StorageMediaItemDetails = {
  thumbnailUrl: 'http://www.google.com/videos/1',
  fullUrl: 'http://www.google.com/videos/1=dv',
  downloadUrl: 'http://www.google.com/videos/1=dv',
  mimeType: 'video/mp4',
  width: 200,
  height: 300,
};

const MEDIA_ITEM_AUDIO: MediaItem = {
  id: 'mediaItem3',
  fileName: 'dog.mp3',
  hashCode: '1234',
  gPhotosMediaItemId: 'gPhotosClientId1:gPhotosMediaItem3',
  width: 200,
  height: 300,
  dateTaken: new Date('2024-05-27T13:17:46.000Z'),
  mimeType: 'audio/mp3',
};

const STORAGE_MEDIA_ITEM_AUDIO: StorageMediaItemDetails = {
  thumbnailUrl: 'http://www.google.com/audio/1',
  fullUrl: 'http://www.google.com/audio/1',
  downloadUrl: 'http://www.google.com/audio/1',
  mimeType: 'audio/mp3',
};

describe('MediaViewerComponent', () => {
  let mockNavigator: jasmine.SpyObj<Navigator>;
  let component: MediaViewerComponent;
  let fixture: ComponentFixture<MediaViewerComponent>;
  let store: MockStore;
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  beforeEach(async () => {
    mockNavigator = jasmine.createSpyObj(Navigator, ['canShare', 'share']);
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getMediaItem',
      'getStorageMediaItem',
    ]);

    await TestBed.configureTestingModule({
      imports: [MediaViewerComponent],
      providers: [
        provideMockStore({
          initialState: {
            [dialogsState.FEATURE_KEY]: dialogsState.initialState,
          },
          selectors: [
            { selector: authState.selectAuthToken, value: 'mockAccessToken' },
          ],
        }),
        { provide: NAVIGATOR, useValue: mockNavigator },
        { provide: WebApiService, useValue: mockWebApiService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(MediaViewerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  it('should not display dialog and render component', () => {
    const dialog = fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeFalse();

    expect(component).toBeTruthy();
  });

  it('should show dialog and spinner given data is still loading', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toPending<MediaItemDetailsApiResponse>()),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toPending<GetStorageMediaItemDetailsResponse>()),
    );
    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem1')],
      },
    });
    store.refreshState();

    const dialog = fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const spinner = fixture.nativeElement.querySelector('.loading-spinner');
    expect(spinner).toBeTruthy();
  });

  it('should render error message given unhandled mime type', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_AUDIO)),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_AUDIO)),
    );

    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem3')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const dialog = fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const errorMessage = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-unknown"]',
    );
    expect(errorMessage.textContent!.trim()).toEqual(
      'Unhandled media type: audio/mp3',
    );
  });

  it('should render items correctly given loaded image data', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_IMAGE)),
    );

    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem1')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const dialog = fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const formattedText = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-formatted-date-text"]',
    );
    expect(formattedText.textContent!.trim()).toBeTruthy();

    const newWindowButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-new-window-button"]',
    );
    expect(newWindowButton).toBeTruthy();
    expect(newWindowButton.getAttribute('href')).toEqual(
      'http://www.google.com/photos/1=w200-h300',
    );

    const shareButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-share-button"]',
    );
    expect(shareButton).toBeTruthy();

    const downloadButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-download-button"]',
    );
    expect(downloadButton).toBeTruthy();
    expect(downloadButton.getAttribute('href')).toEqual(
      'http://www.google.com/photos/1=d',
    );
    expect(downloadButton.getAttribute('download')).toEqual('dog.png');

    const closeDialogButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-close-button"]',
    );
    expect(closeDialogButton).toBeTruthy();

    const image = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-image"]',
    );
    expect(image.getAttribute('src')).toEqual(
      'http://www.google.com/photos/1=w200-h300',
    );

    const locationText = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-location-text"]',
    );
    expect(locationText.textContent!.trim()).toEqual('@ 123, 456');
  });

  it('should render items correctly given loaded video data', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_VIDEO)),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_VIDEO)),
    );
    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem2')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const dialog = fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const formattedText = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-formatted-date-text"]',
    );
    expect(formattedText.textContent!.trim()).toBeTruthy();

    const newWindowButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-new-window-button"]',
    );
    expect(newWindowButton).toBeTruthy();
    expect(newWindowButton.getAttribute('href')).toEqual(
      'http://www.google.com/videos/1=dv',
    );

    const shareButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-share-button"]',
    );
    expect(shareButton).toBeTruthy();

    const downloadButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-download-button"]',
    );
    expect(downloadButton).toBeTruthy();
    expect(downloadButton.getAttribute('href')).toEqual(
      'http://www.google.com/videos/1=dv',
    );
    expect(downloadButton.getAttribute('download')).toEqual('dog.mp4');

    const closeDialogButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-close-button"]',
    );
    expect(closeDialogButton).toBeTruthy();

    const video = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-video"]',
    );
    expect(video).toBeTruthy();

    const locationText = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-location-text"]',
    );
    expect(locationText.textContent!.trim()).toEqual('@ 123, 456');
  });

  it('should not render location when data has no location data', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(
        toSuccess({
          ...MEDIA_ITEM_IMAGE,
          location: undefined,
        }),
      ),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_IMAGE)),
    );
    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem1')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const locationText = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-location-text"]',
    );
    expect(locationText).toBeFalsy();
  });

  it('should call navigator api correctly when user clicks on share button on an image', () => {
    mockNavigator.canShare.and.returnValue(true);
    mockNavigator.share.and.resolveTo(undefined);
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_IMAGE)),
    );
    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem1')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const shareButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-share-button"]',
    );
    shareButton.click();

    expect(mockNavigator.share).toHaveBeenCalledWith({
      title: 'dog.png',
      text: 'Photo from Photos Drive',
      url: 'http://www.google.com/photos/1=w200-h300',
    });
  });

  it('should call navigator api correctly when user clicks on share button on a video', () => {
    mockNavigator.canShare.and.returnValue(true);
    mockNavigator.share.and.resolveTo(undefined);
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_VIDEO)),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_VIDEO)),
    );
    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem2')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const shareButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-share-button"]',
    );
    shareButton.click();

    expect(mockNavigator.share).toHaveBeenCalledWith({
      title: 'dog.mp4',
      text: 'Photo from Photos Drive',
      url: 'http://www.google.com/videos/1=dv',
    });
  });

  it('should not call navigator.share() when user clicks on share button but sharing fails', () => {
    mockNavigator.canShare.and.returnValue(false);
    mockNavigator.share.and.resolveTo(undefined);
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_IMAGE)),
    );
    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem1')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const shareButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-share-button"]',
    );
    shareButton.click();

    expect(mockNavigator.share).not.toHaveBeenCalled();
  });

  it('should dispatch an event when user clicks on the close button', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM_IMAGE)),
    );
    store.setState({
      [dialogsState.FEATURE_KEY]: {
        requests: [new MediaViewerRequest('mediaItem1')],
      },
    });
    store.refreshState();
    fixture.autoDetectChanges();

    const closeDialogButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-close-button"]',
    );
    closeDialogButton.click();
    fixture.autoDetectChanges();

    expect(store.dispatch).toHaveBeenCalledWith(dialogsActions.closeDialog());
  });
});
