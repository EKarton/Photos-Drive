import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { NAVIGATOR } from '../../../app.tokens';
import { authState } from '../../../auth/store';
import {
  toFailure,
  toPending,
  toSuccess,
} from '../../../shared/results/results';
import {
  GetGPhotosMediaItemDetailsResponse,
  GPhotosMediaItem,
} from '../../services/web-api/types/gphotos-media-item';
import {
  MediaItem,
  MediaItemDetailsApiResponse,
} from '../../services/web-api/types/media-item';
import { WebApiService } from '../../services/web-api/web-api.service';
import { MediaViewerComponent } from '../media-viewer.component';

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

const GPHOTOS_MEDIA_ITEM_IMAGE: GPhotosMediaItem = {
  baseUrl: 'http://www.google.com/photos/1',
  mimeType: 'image/png',
  mediaMetadata: {
    creationTime: '',
    width: '200',
    height: '300',
  },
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

const GPHOTOS_MEDIA_ITEM_VIDEO: GPhotosMediaItem = {
  baseUrl: 'http://www.google.com/videos/1',
  mimeType: 'video/mp4',
  mediaMetadata: {
    creationTime: '',
    width: '200',
    height: '300',
  },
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

const GPHOTOS_MEDIA_ITEM_AUDIO: GPhotosMediaItem = {
  baseUrl: 'http://www.google.com/audio/1',
  mimeType: 'audio/mp3',
  mediaMetadata: {
    creationTime: '',
  },
};

const MEDIA_ITEM_IMAGE_4: MediaItem = {
  id: 'mediaItem4',
  fileName: 'cat.png',
  hashCode: '5678',
  location: {
    latitude: 10,
    longitude: 20,
  },
  gPhotosMediaItemId: 'gPhotosClientId1:gPhotosMediaItem4',
  width: 400,
  height: 300,
  dateTaken: new Date('2024-06-01T10:00:00.000Z'),
  mimeType: 'image/png',
};

const GPHOTOS_MEDIA_ITEM_IMAGE_4: GPhotosMediaItem = {
  baseUrl: 'http://www.google.com/photos/4',
  mimeType: 'image/png',
  mediaMetadata: {
    creationTime: '',
    width: '400',
    height: '300',
  },
};

describe('MediaViewerComponent', () => {
  let mockNavigator: jasmine.SpyObj<Navigator>;
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  const configureMultiItemMocks = () => {
    const mediaMap: Record<string, MediaItem> = {
      mediaItem1: MEDIA_ITEM_IMAGE,
      mediaItem2: MEDIA_ITEM_VIDEO,
      mediaItem3: MEDIA_ITEM_AUDIO,
      mediaItem4: MEDIA_ITEM_IMAGE_4,
    };
    const gPhotosMap: Record<string, GPhotosMediaItem> = {
      [MEDIA_ITEM_IMAGE.gPhotosMediaItemId]: GPHOTOS_MEDIA_ITEM_IMAGE,
      [MEDIA_ITEM_VIDEO.gPhotosMediaItemId]: GPHOTOS_MEDIA_ITEM_VIDEO,
      [MEDIA_ITEM_AUDIO.gPhotosMediaItemId]: GPHOTOS_MEDIA_ITEM_AUDIO,
      [MEDIA_ITEM_IMAGE_4.gPhotosMediaItemId]: GPHOTOS_MEDIA_ITEM_IMAGE_4,
    };

    mockWebApiService.getMediaItem.and.callFake((_, id) =>
      of(toSuccess(mediaMap[id])),
    );
    mockWebApiService.getGPhotosMediaItem.and.callFake((_, req) =>
      of(toSuccess(gPhotosMap[req.gPhotosMediaItemId])),
    );
  };

  const createViewer = (
    mediaItemIds: string[],
    initialMediaItemId: string,
    options?: {
      hasMore?: boolean;
      isLoadingMore?: boolean;
      loadMoreError?: Error;
    },
  ): ComponentFixture<MediaViewerComponent> => {
    const fixture = TestBed.createComponent(MediaViewerComponent);
    fixture.componentRef.setInput('mediaItemIds', mediaItemIds);
    fixture.componentRef.setInput('initialMediaItemId', initialMediaItemId);
    if (options?.hasMore !== undefined) {
      fixture.componentRef.setInput('hasMore', options.hasMore);
    }
    if (options?.isLoadingMore !== undefined) {
      fixture.componentRef.setInput('isLoadingMore', options.isLoadingMore);
    }
    if (options?.loadMoreError !== undefined) {
      fixture.componentRef.setInput('loadMoreError', options.loadMoreError);
    }
    fixture.detectChanges();
    return fixture;
  };

  beforeEach(async () => {
    mockNavigator = jasmine.createSpyObj(Navigator, ['canShare', 'share']);
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getMediaItem',
      'getGPhotosMediaItem',
    ]);

    await TestBed.configureTestingModule({
      imports: [MediaViewerComponent],
      providers: [
        provideMockStore({
          selectors: [
            { selector: authState.selectAuthToken, value: 'mockAccessToken' },
          ],
        }),
        { provide: NAVIGATOR, useValue: mockNavigator },
        { provide: WebApiService, useValue: mockWebApiService },
      ],
    }).compileComponents();
  });

  it('should show dialog and spinner given data is still loading', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toPending<MediaItemDetailsApiResponse>()),
    );
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toPending<GetGPhotosMediaItemDetailsResponse>()),
    );

    const fixture = createViewer(['mediaItem1'], 'mediaItem1');

    const dialog: HTMLDialogElement =
      fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const spinner = fixture.nativeElement.querySelector('.loading-spinner');
    expect(spinner).toBeTruthy();
  });

  it('should render error message when loading media fails', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toFailure<MediaItemDetailsApiResponse>(new Error('Network error'))),
    );

    const fixture = createViewer(['mediaItem1'], 'mediaItem1');

    const errorEl = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-error"]',
    );
    expect(errorEl.textContent!.trim()).toEqual('Error: Network error');
  });

  it('should render error message given unhandled mime type', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_AUDIO)),
    );
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_AUDIO)),
    );

    const fixture = createViewer(['mediaItem3'], 'mediaItem3');

    const dialog: HTMLDialogElement =
      fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const errorMessage = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-unknown"]',
    );
    expect(errorMessage.textContent!.trim()).toEqual(
      'Unhandled media type: audio/mp3',
    );
  });

  it('should render single image without navigation arrows or counter', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_IMAGE)),
    );

    const fixture = createViewer(['mediaItem1'], 'mediaItem1');

    const dialog: HTMLDialogElement =
      fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const formattedText = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-formatted-date-text"]',
    );
    expect(formattedText.textContent!.trim()).toBeTruthy();

    const newWindowButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-new-window-button"]',
    );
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

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-counter"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-prev-button"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-next-button"]',
      ),
    ).toBeNull();
  });

  it('should render items correctly given loaded video data', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_VIDEO)),
    );
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_VIDEO)),
    );

    const fixture = createViewer(['mediaItem2'], 'mediaItem2');

    const dialog: HTMLDialogElement =
      fixture.nativeElement.querySelector('dialog');
    expect(dialog.open).toBeTrue();

    const newWindowButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-new-window-button"]',
    );
    expect(newWindowButton.getAttribute('href')).toEqual(
      'http://www.google.com/videos/1=dv',
    );

    const downloadButton = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-download-button"]',
    );
    expect(downloadButton.getAttribute('href')).toEqual(
      'http://www.google.com/videos/1=dv',
    );
    expect(downloadButton.getAttribute('download')).toEqual('dog.mp4');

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
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_IMAGE)),
    );

    const fixture = createViewer(['mediaItem1'], 'mediaItem1');

    const locationText = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-location-text"]',
    );
    expect(locationText).toBeFalsy();
  });

  it('should fall back to single item when mediaItemIds does not contain initialMediaItemId', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_IMAGE)),
    );

    const fixture = createViewer(['otherItem'], 'mediaItem1');

    expect(
      fixture.nativeElement.querySelectorAll(
        '[data-testid="media-viewer-slide"]',
      ).length,
    ).toBe(1);
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-counter"]',
      ),
    ).toBeNull();
  });

  it('should navigate between previous and next photos using buttons and preload adjacent slides', () => {
    configureMultiItemMocks();

    const fixture = createViewer(
      ['mediaItem1', 'mediaItem2', 'mediaItem4'],
      'mediaItem1',
    );

    // At first photo (1 / 3): no prev button, next button visible, adjacent video preloaded
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('1 / 3');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-prev-button"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-next-button"]',
      ),
    ).toBeTruthy();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-image"]')
        .getAttribute('src'),
    ).toEqual('http://www.google.com/photos/1=w200-h300');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-adjacent-video"]',
      ),
    ).toBeTruthy();
    // Third item is outside the preload window initially
    expect(mockWebApiService.getMediaItem).toHaveBeenCalledTimes(2);

    // Click next -> move to photo 2 / 3 (video)
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-next-button"]')
      .click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 3');
    expect(
      fixture.nativeElement.querySelector('[data-testid="media-viewer-video"]'),
    ).toBeTruthy();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-prev-button"]',
      ),
    ).toBeTruthy();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-next-button"]',
      ),
    ).toBeTruthy();
    expect(
      fixture.nativeElement.querySelectorAll(
        '[data-testid="media-viewer-adjacent-image"]',
      ).length,
    ).toBe(2);

    // Spy on video pause before moving away from video slide
    const videoEl: HTMLVideoElement = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-video"]',
    );
    const pauseSpy = spyOn(videoEl, 'pause');

    // Click next -> move to photo 3 / 3 (cat.png), pausing video
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-next-button"]')
      .click();
    fixture.detectChanges();

    expect(pauseSpy).toHaveBeenCalled();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('3 / 3');
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-image"]')
        .getAttribute('src'),
    ).toEqual('http://www.google.com/photos/4=w400-h300');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-next-button"]',
      ),
    ).toBeNull();

    // Click previous -> back to 2 / 3
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-prev-button"]')
      .click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 3');
  });

  it('should navigate with ArrowLeft and ArrowRight keys', () => {
    configureMultiItemMocks();

    const fixture = createViewer(['mediaItem1', 'mediaItem4'], 'mediaItem1');

    // ArrowLeft at start stays on first photo
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('1 / 2');

    // Unrelated key does nothing
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'KeyA' }));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('1 / 2');

    // ArrowRight navigates to 2 / 2
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 2');

    // ArrowRight at end stays on 2 / 2
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 2');

    // ArrowLeft navigates back to 1 / 2
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('1 / 2');
  });

  it('should update active photo when user horizontally scrolls the carousel and align on resize', () => {
    configureMultiItemMocks();

    const fixture = createViewer(
      ['mediaItem1', 'mediaItem2', 'mediaItem4'],
      'mediaItem2',
    );

    const carousel: HTMLDivElement = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-carousel"]',
    );

    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 3');

    const slideWidth = carousel.clientWidth;
    expect(slideWidth).toBeGreaterThan(0);

    // Trigger resize -> aligns carousel to active index (1 * slideWidth)
    window.dispatchEvent(new Event('resize'));
    expect(carousel.scrollLeft).toEqual(slideWidth);

    // Scroll event staying on same slide does not change active index
    carousel.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 3');

    // User scrolls horizontally to slide 3 (index 2)
    carousel.scrollLeft = 2 * slideWidth;
    carousel.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();

    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('3 / 3');
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-image"]')
        .getAttribute('src'),
    ).toEqual('http://www.google.com/photos/4=w400-h300');

    // Programmatic navigation ignores intermediate scroll until reaching target
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-prev-button"]')
      .click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 3');

    carousel.scrollLeft = Math.round(1.8 * slideWidth);
    carousel.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 3');

    carousel.scrollLeft = slideWidth;
    carousel.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 3');

    // Manual pointer/wheel interrupts programmatic scroll immediately
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-prev-button"]')
      .click();
    fixture.detectChanges();
    carousel.dispatchEvent(new Event('pointerdown'));
    carousel.dispatchEvent(new Event('wheel'));
    carousel.scrollLeft = 2 * slideWidth;
    carousel.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('3 / 3');
  });

  it('should call navigator api correctly when user clicks on share button on an image', () => {
    mockNavigator.canShare.and.returnValue(true);
    mockNavigator.share.and.resolveTo(undefined);
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_IMAGE)),
    );

    const fixture = createViewer(['mediaItem1'], 'mediaItem1');

    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-share-button"]')
      .click();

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
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_VIDEO)),
    );

    const fixture = createViewer(['mediaItem2'], 'mediaItem2');

    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-share-button"]')
      .click();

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
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_IMAGE)),
    );

    const fixture = createViewer(['mediaItem1'], 'mediaItem1');

    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-share-button"]')
      .click();

    expect(mockNavigator.share).not.toHaveBeenCalled();
  });

  it('should emit closed when user clicks close button, backdrop, or cancels dialog', () => {
    mockWebApiService.getMediaItem.and.returnValue(
      of(toSuccess(MEDIA_ITEM_IMAGE)),
    );
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(GPHOTOS_MEDIA_ITEM_IMAGE)),
    );

    const fixture = createViewer(['mediaItem1'], 'mediaItem1');
    const closedSpy = jasmine.createSpy('closed');
    fixture.componentInstance.closed.subscribe(closedSpy);

    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-close-button"]')
      .click();
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-backdrop"]')
      .click();
    fixture.nativeElement
      .querySelector('dialog')
      .dispatchEvent(new Event('cancel'));

    expect(closedSpy).toHaveBeenCalledTimes(3);
  });

  it('should emit loadMore at the end of a lazy list and display newly loaded photos seamlessly', () => {
    configureMultiItemMocks();

    const fixture = TestBed.createComponent(MediaViewerComponent);
    const loadMoreSpy = jasmine.createSpy('loadMore').and.callFake(() => {
      fixture.componentRef.setInput('isLoadingMore', true);
    });
    fixture.componentInstance.loadMore.subscribe(loadMoreSpy);

    fixture.componentRef.setInput('mediaItemIds', ['mediaItem1', 'mediaItem2']);
    fixture.componentRef.setInput('initialMediaItemId', 'mediaItem1');
    fixture.componentRef.setInput('hasMore', true);
    fixture.detectChanges();

    // Photo 1 / 2+: loadMore is not emitted yet
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('1 / 2+');
    expect(loadMoreSpy).not.toHaveBeenCalled();

    // Navigate to photo 2 / 2+ (end of currently loaded items) -> emits loadMore
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-next-button"]')
      .click();
    fixture.detectChanges();

    expect(loadMoreSpy).toHaveBeenCalledTimes(1);
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 2+');

    // Advance onto trailing load-more slide while request is pending
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-next-button"]')
      .click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-counter"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-load-more-loading"]',
      ),
    ).toBeTruthy();

    // Page 2 resolves with mediaItem4 and no more pages -> active slide shows mediaItem4
    fixture.componentRef.setInput('mediaItemIds', [
      'mediaItem1',
      'mediaItem2',
      'mediaItem4',
    ]);
    fixture.componentRef.setInput('isLoadingMore', false);
    fixture.componentRef.setInput('hasMore', false);
    fixture.detectChanges();

    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('3 / 3');
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-image"]')
        .getAttribute('src'),
    ).toEqual('http://www.google.com/photos/4=w400-h300');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-load-more-slide"]',
      ),
    ).toBeNull();
  });

  it('should display load-more error and emit loadMore on manual retry from trailing slide', () => {
    configureMultiItemMocks();

    const fixture = TestBed.createComponent(MediaViewerComponent);
    const loadMoreSpy = jasmine.createSpy('loadMore');
    fixture.componentInstance.loadMore.subscribe(loadMoreSpy);

    fixture.componentRef.setInput('mediaItemIds', ['mediaItem1']);
    fixture.componentRef.setInput('initialMediaItemId', 'mediaItem1');
    fixture.componentRef.setInput('hasMore', true);
    fixture.componentRef.setInput(
      'loadMoreError',
      new Error('Failed to fetch page 2'),
    );
    fixture.detectChanges();

    // Does not auto-retry while an error is present
    expect(loadMoreSpy).not.toHaveBeenCalled();

    // Scroll onto trailing load-more slide
    const carousel: HTMLDivElement = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-carousel"]',
    );
    carousel.dispatchEvent(new Event('pointerdown'));
    carousel.scrollLeft = carousel.clientWidth;
    carousel.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();

    const errorEl: HTMLElement = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-load-more-error"]',
    );
    expect(errorEl.textContent).toContain('Failed to fetch page 2');

    // Clicking Retry emits loadMore
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-load-more-button"]')
      .click();
    fixture.detectChanges();

    expect(loadMoreSpy).toHaveBeenCalledTimes(1);
  });

  it('should clamp activeIndex back to last photo when final lazy page returns no additional items', () => {
    configureMultiItemMocks();

    const fixture = createViewer(['mediaItem1', 'mediaItem2'], 'mediaItem2', {
      hasMore: true,
      isLoadingMore: true,
    });

    // Advance to load-more slide (index 2)
    fixture.nativeElement
      .querySelector('[data-testid="media-viewer-next-button"]')
      .click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="media-viewer-load-more-loading"]',
      ),
    ).toBeTruthy();

    // Final page returns empty -> hasMore becomes false while ids stay length 2
    fixture.componentRef.setInput('isLoadingMore', false);
    fixture.componentRef.setInput('hasMore', false);
    fixture.detectChanges();

    const carousel: HTMLDivElement = fixture.nativeElement.querySelector(
      '[data-testid="media-viewer-carousel"]',
    );
    expect(carousel.scrollLeft).toEqual(carousel.clientWidth);
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="media-viewer-counter"]')
        .textContent.trim(),
    ).toEqual('2 / 2');
    expect(
      fixture.nativeElement.querySelector('[data-testid="media-viewer-video"]'),
    ).toBeTruthy();
  });
});
