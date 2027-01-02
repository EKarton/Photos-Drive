import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { MAPBOX_FACTORY_TOKEN, WINDOW } from '../../../app.tokens';
import { authState } from '../../../auth/store';
import { MockMapboxFactory } from '../../../shared/mapbox-factory/__mocks__/MockMapboxFactory';
import { toSuccess } from '../../../shared/results/results';
import { themeState } from '../../../themes/store';
import {
  ListMediaItemsResponse,
  ListMediaItemsSortByFields,
  ListMediaItemsSortDirection,
} from '../../services/web-api/types/list-media-items';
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
        provideRouter([{ path: 'photos', component: ImagesViewComponent }]),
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
    expect(
      (
        fixture.nativeElement.querySelector(
          '[data-testid="sort-by-date-taken-radio-button"]',
        ) as HTMLInputElement
      ).checked,
    ).toBeTrue();
    expect(
      (
        fixture.nativeElement.querySelector(
          '[data-testid="sort-descending-radio-button"]',
        ) as HTMLInputElement
      ).checked,
    ).toBeTrue();
    expect(
      (
        fixture.nativeElement.querySelector(
          '[data-testid="sort-ascending-radio-button"]',
        ) as HTMLInputElement
      ).checked,
    ).toBeFalse();
    expect(mockWebApiService.listMediaItems).toHaveBeenCalledWith(
      'mockAccessToken',
      jasmine.objectContaining({
        albumId: 'album1',
        sortBy: {
          field: ListMediaItemsSortByFields.DATE_TAKEN,
          direction: ListMediaItemsSortDirection.DESCENDING,
        },
      }),
    );
  });

  it('should hydrate filters from URL query params, update URL on apply, and clear filters via DOM', async () => {
    mockWebApiService.listMediaItems.and.returnValue(
      of(toSuccess({ mediaItems: [] })),
    );

    const harness = await RouterTestingHarness.create(
      '/photos?dateOp=after&dateStart=2025-01-01',
    );
    harness.detectChanges();
    const rootEl = harness.routeNativeElement!;

    expect(router.url).toBe('/photos?dateOp=after&dateStart=2025-01-01');
    expect(
      rootEl.querySelector('[data-testid="photos-filter-bar"]'),
    ).toBeTruthy();
    const dateTrigger: HTMLElement = rootEl.querySelector(
      '[data-testid="date-filter-trigger"]',
    )!;
    expect(dateTrigger.textContent).toContain('2025-01-01');
    expect(
      rootEl.querySelector('[data-testid="images-list-empty"]')?.textContent,
    ).toContain('No photos match the selected filters.');

    // Clear filters via empty state button in the DOM
    (
      rootEl.querySelector(
        '[data-testid="images-list-clear-filters-button"]',
      ) as HTMLButtonElement
    ).click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(router.url).toBe('/photos');
    expect(
      rootEl.querySelector('[data-testid="clear-all-filters-button"]'),
    ).toBeNull();
    expect(
      rootEl.querySelector('[data-testid="images-list-empty"]')?.textContent,
    ).toContain('No photos found.');

    // Apply a new date filter via DOM and verify URL updates
    (
      rootEl.querySelector(
        '[data-testid="date-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    harness.detectChanges();

    const dateInput = document.querySelector(
      '[data-testid="date-filter-single-input"]',
    ) as HTMLInputElement;
    dateInput.value = '2025-06-15';
    dateInput.dispatchEvent(new Event('input'));
    harness.detectChanges();

    (
      document.querySelector(
        '[data-testid="date-filter-panel-apply"]',
      ) as HTMLButtonElement
    ).click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(router.url).toBe('/photos?dateOp=after&dateStart=2025-06-15');
    expect(
      rootEl.querySelector('[data-testid="date-filter-trigger"]')?.textContent,
    ).toContain('2025-06-15');
  });

  it('should render map of images without filter bar when albumId is set', () => {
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

  it('should overlay filter bar inside the map when on All Photos tab in map view', async () => {
    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(PAGE_1)));
    const harness = await RouterTestingHarness.create('/photos');
    harness.detectChanges();
    const rootEl = harness.routeNativeElement!;

    (
      rootEl.querySelector('app-content-images-view-dropdown') as HTMLElement
    ).click();
    harness.detectChanges();
    (
      rootEl.querySelector(
        '[data-testid="map-view-radio-button"]',
      ) as HTMLElement
    ).click();
    harness.detectChanges();

    expect(
      rootEl.querySelector(
        'app-content-images-map [data-testid="map-top-left-overlay"] [data-testid="photos-filter-bar"]',
      ),
    ).toBeTruthy();
  });

  it('should apply folder and region filters end-to-end via DOM and sync URL and API queries', async () => {
    mockWebApiService.listMediaItems.and.returnValue(of(toSuccess(PAGE_1)));
    mockWebApiService.getAlbum.and.returnValue(
      of(
        toSuccess({
          id: 'c1:root',
          albumName: '',
          numChildAlbums: 1,
          numMediaItems: 0,
        }),
      ),
    );
    mockWebApiService.listAlbums.and.returnValue(
      of(
        toSuccess({
          albums: [
            {
              id: 'c1:trips',
              albumName: 'Trips',
              parentAlbumId: 'c1:root',
              numChildAlbums: 0,
              numMediaItems: 4,
            },
          ],
        }),
      ),
    );

    const harness = await RouterTestingHarness.create('/photos');
    harness.detectChanges();
    const rootEl = harness.routeNativeElement!;

    // Apply Folder filter through DOM
    (
      rootEl.querySelector(
        '[data-testid="folder-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    harness.detectChanges();
    (
      document.querySelector(
        '[data-testid="expand-folder-c1:root"]',
      ) as HTMLButtonElement
    ).click();
    harness.detectChanges();
    (
      document.querySelector(
        '[data-testid="select-folder-c1:trips"]',
      ) as HTMLButtonElement
    ).click();
    harness.detectChanges();
    (
      document.querySelector(
        '[data-testid="folder-filter-panel-apply"]',
      ) as HTMLButtonElement
    ).click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(router.url).toBe(
      '/photos?albumId=c1:trips&albumName=All%20Photos%20%2F%20Trips',
    );
    expect(
      rootEl.querySelector('[data-testid="folder-filter-trigger"]')
        ?.textContent,
    ).toContain('All Photos / Trips');

    // Apply Region filter through DOM
    (
      rootEl.querySelector(
        '[data-testid="region-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    harness.detectChanges();

    const latInput = document.querySelector(
      '[data-testid="region-filter-lat-input"]',
    ) as HTMLInputElement;
    latInput.value = '37.7749';
    latInput.dispatchEvent(new Event('input'));
    const lngInput = document.querySelector(
      '[data-testid="region-filter-lng-input"]',
    ) as HTMLInputElement;
    lngInput.value = '-122.4194';
    lngInput.dispatchEvent(new Event('input'));
    const radiusInput = document.querySelector(
      '[data-testid="region-filter-radius-input"]',
    ) as HTMLInputElement;
    radiusInput.value = '10';
    radiusInput.dispatchEvent(new Event('input'));
    harness.detectChanges();

    (
      document.querySelector(
        '[data-testid="region-filter-panel-apply"]',
      ) as HTMLButtonElement
    ).click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    expect(router.url).toBe(
      '/photos?albumId=c1:trips&albumName=All%20Photos%20%2F%20Trips&regionMode=coordinates&lat=37.7749&lng=-122.4194&radius=10&unit=km',
    );
    expect(
      rootEl.querySelector('[data-testid="region-filter-trigger"]')
        ?.textContent,
    ).toContain('10 km');
    expect(mockWebApiService.listMediaItems).toHaveBeenCalledWith(
      'mockAccessToken',
      jasmine.objectContaining({
        albumId: 'c1:trips',
        includeSubAlbums: true,
        locationRange: {
          latitude: 37.7749,
          longitude: -122.4194,
          range: 10000,
        },
      }),
    );
  });
});
