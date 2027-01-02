import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { WINDOW } from '../../../../../app.tokens';
import { authState } from '../../../../../auth/store';
import { toPending, toSuccess } from '../../../../../shared/results/results';
import {
  GetGPhotosMediaItemDetailsResponse,
  GPhotosMediaItem,
} from '../../../../services/web-api/types/gphotos-media-item';
import { WebApiService } from '../../../../services/web-api/web-api.service';
import { ImageComponent } from '../image.component';

const G_MEDIA_ITEM_DETAILS_PHOTO_1: GPhotosMediaItem = {
  baseUrl: 'http://www.google.com/photos/1',
  mimeType: 'image/jpeg',
  mediaMetadata: {
    creationTime: '',
    width: '4032',
    height: '3024',
  },
};

describe('ImageComponent', () => {
  let mockWindow: Window;
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  beforeEach(async () => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getGPhotosMediaItem',
    ]);

    await TestBed.configureTestingModule({
      imports: [ImageComponent],
      providers: [
        provideNoopAnimations(),
        provideMockStore({
          selectors: [
            { selector: authState.selectAuthToken, value: 'mockAccessToken' },
          ],
        }),
        {
          provide: WINDOW,
          useValue: { open: jasmine.createSpy() },
        },
        {
          provide: WebApiService,
          useValue: mockWebApiService,
        },
      ],
    }).compileComponents();

    mockWindow = TestBed.inject(WINDOW);
  });

  it('should render skeleton when media item is not loaded yet', () => {
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toPending<GetGPhotosMediaItemDetailsResponse>()),
    );

    const fixture = TestBed.createComponent(ImageComponent);
    fixture.componentRef.setInput('mediaItemId', 'photos1');
    fixture.componentRef.setInput('gPhotosMediaItemId', 'gPhotos1');
    fixture.componentRef.setInput('fileName', 'dog.png');
    fixture.componentRef.setInput('width', 250);
    fixture.componentRef.setInput('height', 300);
    fixture.detectChanges();

    const spinner = fixture.nativeElement.querySelector(
      '[data-testid="image-loading"]',
    );
    expect(spinner).toBeTruthy();
  });

  it('should fetch gphotos media item and render image when it is in viewport', () => {
    mockWebApiService.getGPhotosMediaItem.and.returnValue(
      of(toSuccess(G_MEDIA_ITEM_DETAILS_PHOTO_1)),
    );
    const fixture = TestBed.createComponent(ImageComponent);
    fixture.componentRef.setInput('mediaItemId', 'photos1');
    fixture.componentRef.setInput('gPhotosMediaItemId', 'gPhotos1');
    fixture.componentRef.setInput('fileName', 'dog.png');
    fixture.componentRef.setInput('width', 250);
    fixture.componentRef.setInput('height', 300);
    fixture.detectChanges();

    fixture.debugElement
      .query(By.css('[inViewport]'))
      .triggerEventHandler('inViewportAction', { visible: true });
    fixture.detectChanges();

    expect(mockWebApiService.getGPhotosMediaItem).toHaveBeenCalledWith(
      'mockAccessToken',
      { gPhotosMediaItemId: 'gPhotos1' },
    );

    const image = fixture.nativeElement.querySelector(
      '[data-testid="media-item-image"]',
    );
    expect(image.src).toEqual('http://www.google.com/photos/1');
    expect(image.width).toEqual(250);
  });

  [
    {
      event: new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        ctrlKey: true,
      }),
    },
    {
      event: new MouseEvent('click', { ctrlKey: true }),
    },
  ].forEach(({ event }) => {
    it(`should open image in new tab when user emits event ${event} on image`, () => {
      mockWebApiService.getGPhotosMediaItem.and.returnValue(
        of(toSuccess(G_MEDIA_ITEM_DETAILS_PHOTO_1)),
      );
      const fixture = TestBed.createComponent(ImageComponent);
      fixture.componentRef.setInput('mediaItemId', 'photos1');
      fixture.componentRef.setInput('gPhotosMediaItemId', 'gPhotos1');
      fixture.componentRef.setInput('fileName', 'dog.png');
      fixture.componentRef.setInput('width', 250);
      fixture.componentRef.setInput('height', 300);
      fixture.detectChanges();
      fixture.debugElement
        .query(By.css('[inViewport]'))
        .triggerEventHandler('inViewportAction', { visible: true });
      fixture.detectChanges();

      fixture.nativeElement
        .querySelector('[data-testid="media-item-image"]')
        .dispatchEvent(event);

      expect(mockWindow.open).toHaveBeenCalledWith(
        'http://www.google.com/photos/1=w4032-h3024',
        '_blank',
      );
    });
  });

  [
    {
      event: new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
      }),
    },
    {
      event: new MouseEvent('click'),
    },
  ].forEach(({ event }) => {
    it(`should emit selected with mediaItemId when user emits ${event} on image`, () => {
      mockWebApiService.getGPhotosMediaItem.and.returnValue(
        of(toSuccess(G_MEDIA_ITEM_DETAILS_PHOTO_1)),
      );
      const fixture = TestBed.createComponent(ImageComponent);
      const selectedSpy = jasmine.createSpy('selected');
      fixture.componentInstance.selected.subscribe(selectedSpy);

      fixture.componentRef.setInput('mediaItemId', 'photos1');
      fixture.componentRef.setInput('gPhotosMediaItemId', 'gPhotos1');
      fixture.componentRef.setInput('fileName', 'dog.png');
      fixture.componentRef.setInput('width', 250);
      fixture.componentRef.setInput('height', 300);
      fixture.detectChanges();
      fixture.debugElement
        .query(By.css('[inViewport]'))
        .triggerEventHandler('inViewportAction', { visible: true });
      fixture.detectChanges();

      fixture.nativeElement
        .querySelector('[data-testid="media-item-image"]')
        .dispatchEvent(event);

      expect(selectedSpy).toHaveBeenCalledWith('photos1');
    });
  });
});
