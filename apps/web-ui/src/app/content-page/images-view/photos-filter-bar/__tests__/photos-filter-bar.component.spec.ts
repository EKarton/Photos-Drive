import { Component, input, linkedSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../auth/store';
import { toSuccess } from '../../../../shared/results/results';
import { Album } from '../../../services/web-api/types/album';
import { WebApiService } from '../../../services/web-api/web-api.service';
import { PhotosFilterState } from '../photos-filter.model';
import { PhotosFilterBarComponent } from '../photos-filter-bar.component';

const ROOT_ALBUM: Album = {
  id: 'c1:root',
  albumName: '',
  numChildAlbums: 1,
  numMediaItems: 0,
};

const TRIPS_ALBUM: Album = {
  id: 'c1:trips',
  albumName: 'Trips',
  parentAlbumId: 'c1:root',
  numChildAlbums: 0,
  numMediaItems: 5,
};

@Component({
  standalone: true,
  selector: 'app-photos-filter-bar-test-host',
  imports: [PhotosFilterBarComponent],
  template: `
    <app-photos-filter-bar
      [filters]="filters()"
      (filtersChange)="filters.set($event)"
    />
  `,
})
class PhotosFilterBarTestHostComponent {
  readonly initialFilters = input<PhotosFilterState>({});
  readonly filters = linkedSignal(() => this.initialFilters());
}

describe('PhotosFilterBarComponent', () => {
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  beforeEach(async () => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getAlbum',
      'listAlbums',
    ]);
    mockWebApiService.getAlbum.and.returnValue(of(toSuccess(ROOT_ALBUM)));
    mockWebApiService.listAlbums.and.returnValue(
      of(toSuccess({ albums: [TRIPS_ALBUM] })),
    );

    await TestBed.configureTestingModule({
      imports: [PhotosFilterBarTestHostComponent],
      providers: [
        { provide: WebApiService, useValue: mockWebApiService },
        provideMockStore({
          selectors: [
            { selector: authState.selectAuthToken, value: 'mock-token' },
          ],
        }),
      ],
    }).compileComponents();
  });

  it('opens and closes popovers, applies folder/date/region filters, and clears them via DOM', () => {
    const fixture = TestBed.createComponent(PhotosFilterBarTestHostComponent);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="clear-all-filters-button"]',
      ),
    ).toBeNull();

    // Open folder popover and close via close button
    (
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      document.querySelector('[data-testid="folder-filter-popover"]'),
    ).toBeTruthy();

    (
      document.querySelector(
        '[aria-label="Close filter menu"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      document.querySelector('[data-testid="folder-filter-popover"]'),
    ).toBeNull();

    // Open folder popover, expand root, select Trips, and apply
    (
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      document.querySelector(
        '[data-testid="expand-folder-c1:root"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      document.querySelector(
        '[data-testid="select-folder-c1:trips"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      document.querySelector(
        '[data-testid="folder-filter-panel-apply"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-trigger"]',
      ).textContent,
    ).toContain('All Photos / Trips');

    // Open date popover, enter date, and apply
    (
      fixture.nativeElement.querySelector(
        '[data-testid="date-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const dateInput = document.querySelector(
      '[data-testid="date-filter-single-input"]',
    ) as HTMLInputElement;
    dateInput.value = '2025-01-01';
    dateInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (
      document.querySelector(
        '[data-testid="date-filter-panel-apply"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="date-filter-trigger"]')
        .textContent,
    ).toContain('2025-01-01');

    // Open region popover, enter coordinates/radius, and apply
    (
      fixture.nativeElement.querySelector(
        '[data-testid="region-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const latInput = document.querySelector(
      '[data-testid="region-filter-lat-input"]',
    ) as HTMLInputElement;
    latInput.value = '37.77';
    latInput.dispatchEvent(new Event('input'));
    const lngInput = document.querySelector(
      '[data-testid="region-filter-lng-input"]',
    ) as HTMLInputElement;
    lngInput.value = '-122.41';
    lngInput.dispatchEvent(new Event('input'));
    const radiusInput = document.querySelector(
      '[data-testid="region-filter-radius-input"]',
    ) as HTMLInputElement;
    radiusInput.value = '10';
    radiusInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (
      document.querySelector(
        '[data-testid="region-filter-panel-apply"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="region-filter-trigger"]',
      ).textContent,
    ).toContain('10 km');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="clear-all-filters-button"]',
      ),
    ).toBeTruthy();

    // Clear each filter individually via trailing X buttons
    (
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-clear"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-clear"]',
      ),
    ).toBeNull();

    (
      fixture.nativeElement.querySelector(
        '[data-testid="date-filter-clear"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="date-filter-clear"]'),
    ).toBeNull();

    (
      fixture.nativeElement.querySelector(
        '[data-testid="region-filter-clear"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="clear-all-filters-button"]',
      ),
    ).toBeNull();
  });

  it('displays albumName fallback when path is omitted and clears all filters on Clear Filters click', () => {
    const fixture = TestBed.createComponent(PhotosFilterBarTestHostComponent);
    fixture.componentRef.setInput('initialFilters', {
      folder: { albumId: 'c1:trips', albumName: 'Trips' },
      date: { operator: 'after', startDate: '2025-01-01' },
    });
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-trigger"]',
      ).textContent,
    ).toContain('Trips');

    const clearAllBtn: HTMLButtonElement = fixture.nativeElement.querySelector(
      '[data-testid="clear-all-filters-button"]',
    );
    expect(clearAllBtn).toBeTruthy();
    clearAllBtn.click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="clear-all-filters-button"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-clear"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-testid="date-filter-clear"]'),
    ).toBeNull();
  });
});
