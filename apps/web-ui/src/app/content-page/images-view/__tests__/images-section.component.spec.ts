import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { MAPBOX_FACTORY_TOKEN, WINDOW } from '../../../app.tokens';
import { authState } from '../../../auth/store';
import { MockMapboxFactory } from '../../../shared/mapbox-factory/__mocks__/MockMapboxFactory';
import { toSuccess } from '../../../shared/results/results';
import { themeState } from '../../../themes/store';
import { ListMediaItemsResponse } from '../../services/web-api/types/list-media-items';
import { WebApiService } from '../../services/web-api/web-api.service';
import { albumsState } from '../../store/albums';
import { dialogsState } from '../../store/dialogs';
import { ImageMapMarkerComponent } from '../images-map/images-map-viewer/image-map-marker/image-map-marker.component';
import { ImagesViewComponent } from '../images-view.component';

const PAGE_1: ListMediaItemsResponse = {
  mediaItems: [
    {
      id: 'photos1',
      fileName: 'dog.png',
      hashCode: '',
      gPhotosMediaItemId: 'gPhotosClient1:gPhotosMediaItem1',
      width: 200,
      height: 300,
      dateTaken: new Date('2024-05-27T13:17:46.000Z'),
      mimeType: 'image/png',
    },
    {
      id: 'photos2',
      fileName: 'cat.png',
      hashCode: '',
      gPhotosMediaItemId: 'gPhotosClient1:gPhotosMediaItem2',
      width: 200,
      height: 300,
      dateTaken: new Date('2024-05-27T13:17:46.000Z'),
      mimeType: 'image/png',
    },
  ],
};

describe('ImagesViewComponent', () => {
  let store: MockStore;
  let mockWebApiService: jasmine.SpyObj<WebApiService>;
  let mockMapboxFactory: MockMapboxFactory<ImageMapMarkerComponent>;
  let router: Router;

  beforeEach(async () => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'listMediaItems',
      'getAlbum',
      'listAlbums',
      'getHeatmap',
    ]);
    mockMapboxFactory = new MockMapboxFactory();

    await TestBed.configureTestingModule({
      imports: [ImagesViewComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        provideMockStore({
          initialState: {
            [albumsState.FEATURE_KEY]: albumsState.buildInitialState(),
          },
          selectors: [
            { selector: authState.selectAuthToken, value: 'mockAccessToken' },
            { selector: authState.selectMapboxApiToken, value: 'mockApiToken' },
            { selector: themeState.selectIsDarkMode, value: false },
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
        {
          provide: MAPBOX_FACTORY_TOKEN,
          useValue: mockMapboxFactory,
        },
      ],
    }).compileComponents();

    store = TestBed.inject(MockStore);
    router = TestBed.inject(Router);
    spyOn(store, 'dispatch');
    spyOn(router, 'navigate').and.returnValue(Promise.resolve(true));
  });

  it('should render list of images and hide filter bar when albumId is set', () => {
    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(PAGE_1)));

    const fixture = TestBed.createComponent(ImagesViewComponent);
    fixture.componentRef.setInput('albumId', 'album1');
    fixture.detectChanges();

    store.setState({
      [dialogsState.FEATURE_KEY]: dialogsState.initialState,
    });
    store.refreshState();
    fixture.detectChanges();

    const elements = fixture.nativeElement.querySelectorAll('app-image');
    expect(elements.length).toEqual(2);
    expect(
      fixture.nativeElement.querySelector('[data-testid="photos-filter-bar"]'),
    ).toBeNull();
  });

  it('should render filter bar on All Photos tab, hydrate from URL, and clear filters', () => {
    mockWebApiService.listMediaItems.and.returnValue(
      of(toSuccess({ mediaItems: [] })),
    );
    const route = TestBed.inject(ActivatedRoute);
    Object.defineProperty(route.snapshot, 'queryParams', {
      value: {
        dateOp: 'after',
        dateStart: '2025-01-01',
      },
      configurable: true,
    });

    const fixture = TestBed.createComponent(ImagesViewComponent);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="photos-filter-bar"]'),
    ).toBeTruthy();
    expect(fixture.componentInstance.filters().date).toEqual({
      operator: 'after',
      startDate: '2025-01-01',
    });

    // Clearing filters resets state and syncs URL
    fixture.componentInstance.onClearFilters();
    fixture.detectChanges();
    expect(fixture.componentInstance.filters()).toEqual({});
    expect(router.navigate).toHaveBeenCalled();
  });

  it('should render map of images when user changes view to map view', () => {
    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(PAGE_1)));
    const fixture = TestBed.createComponent(ImagesViewComponent);
    fixture.componentRef.setInput('albumId', 'album1');
    fixture.detectChanges();

    fixture.nativeElement
      .querySelector('app-content-images-view-dropdown')
      .click();
    fixture.detectChanges();
    fixture.nativeElement
      .querySelector('[data-testid="map-view-radio-button"]')
      .click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('app-content-images-map'),
    ).toBeTruthy();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="map-top-left-overlay"] [data-testid="photos-filter-bar"]',
      ),
    ).toBeNull();
  });

  it('should overlay filter bar inside the map when on All Photos tab in map view', () => {
    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(PAGE_1)));
    const fixture = TestBed.createComponent(ImagesViewComponent);
    fixture.detectChanges();

    fixture.nativeElement
      .querySelector('app-content-images-view-dropdown')
      .click();
    fixture.detectChanges();
    fixture.nativeElement
      .querySelector('[data-testid="map-view-radio-button"]')
      .click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        'app-content-images-map [data-testid="map-top-left-overlay"] [data-testid="photos-filter-bar"]',
      ),
    ).toBeTruthy();
  });
});
