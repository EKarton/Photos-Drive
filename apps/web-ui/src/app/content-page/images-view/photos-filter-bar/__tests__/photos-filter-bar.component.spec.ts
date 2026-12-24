import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../auth/store';
import { toSuccess } from '../../../../shared/results/results';
import { WebApiService } from '../../../services/web-api/web-api.service';
import { PhotosFilterBarComponent } from '../photos-filter-bar.component';

describe('PhotosFilterBarComponent', () => {
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  beforeEach(async () => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getAlbum',
      'listAlbums',
    ]);
    mockWebApiService.getAlbum.and.returnValue(
      of(
        toSuccess({
          id: 'c1:root',
          albumName: '',
          numChildAlbums: 0,
          numMediaItems: 0,
        }),
      ),
    );

    await TestBed.configureTestingModule({
      imports: [PhotosFilterBarComponent],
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

  it('toggles single active popover at a time and applies/clears each filter', () => {
    const fixture = TestBed.createComponent(PhotosFilterBarComponent);
    fixture.componentRef.setInput('filters', {});
    const changeSpy = spyOn(fixture.componentInstance.filtersChange, 'emit');
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="clear-all-filters-button"]',
      ),
    ).toBeNull();

    // Open folder, switch to date, close date, ignore closing non-open popover
    fixture.componentInstance.setPopoverOpen('folder', true);
    expect(fixture.componentInstance.openPopover()).toBe('folder');
    fixture.componentInstance.setPopoverOpen('date', true);
    expect(fixture.componentInstance.openPopover()).toBe('date');
    fixture.componentInstance.setPopoverOpen('folder', false);
    expect(fixture.componentInstance.openPopover()).toBe('date');
    fixture.componentInstance.setPopoverOpen('date', false);
    expect(fixture.componentInstance.openPopover()).toBeNull();

    // Apply folder, date, region
    fixture.componentInstance.onApplyFolder({
      albumId: 'c1:a1',
      albumName: 'Trips',
    });
    expect(changeSpy).toHaveBeenCalledWith({
      folder: { albumId: 'c1:a1', albumName: 'Trips' },
    });

    fixture.componentInstance.onApplyDate({
      operator: 'after',
      startDate: '2025-01-01',
    });
    expect(changeSpy).toHaveBeenCalledWith({
      date: { operator: 'after', startDate: '2025-01-01' },
    });

    fixture.componentInstance.onApplyRegion({
      mode: 'coordinates',
      latitude: 37.77,
      longitude: -122.41,
      radius: 10,
      unit: 'km',
    });
    expect(changeSpy).toHaveBeenCalledWith({
      region: {
        mode: 'coordinates',
        latitude: 37.77,
        longitude: -122.41,
        radius: 10,
        unit: 'km',
      },
    });

    // Clear individual filters
    fixture.componentInstance.onClearFolder();
    expect(changeSpy).toHaveBeenCalledWith({ folder: undefined });
    fixture.componentInstance.onClearDate();
    expect(changeSpy).toHaveBeenCalledWith({ date: undefined });
    fixture.componentInstance.onClearRegion();
    expect(changeSpy).toHaveBeenCalledWith({ region: undefined });
  });

  it('displays active chip summaries and Clear Filters button when filters are set', () => {
    const fixture = TestBed.createComponent(PhotosFilterBarComponent);
    fixture.componentRef.setInput('filters', {
      folder: { albumId: 'c1:a1', albumName: 'Trips' },
      date: { operator: 'after', startDate: '2025-01-01' },
      region: {
        mode: 'coordinates',
        latitude: 37.77,
        longitude: -122.41,
        radius: 10,
        unit: 'km',
      },
    });
    const changeSpy = spyOn(fixture.componentInstance.filtersChange, 'emit');
    fixture.detectChanges();

    expect(fixture.componentInstance.folderValueLabel()).toBe('Trips');
    expect(fixture.componentInstance.dateSummary().operatorLabel).toBe('AFTER');
    expect(fixture.componentInstance.regionSummary().operatorLabel).toBe(
      'WITHIN',
    );

    const clearAllBtn: HTMLButtonElement = fixture.nativeElement.querySelector(
      '[data-testid="clear-all-filters-button"]',
    );
    expect(clearAllBtn).toBeTruthy();
    clearAllBtn.click();

    expect(changeSpy).toHaveBeenCalledWith({});
  });
});
