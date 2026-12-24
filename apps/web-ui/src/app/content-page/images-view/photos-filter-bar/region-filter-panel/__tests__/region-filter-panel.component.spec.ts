import { TestBed } from '@angular/core/testing';

import { RegionFilter } from '../../photos-filter.model';
import { RegionFilterPanelComponent } from '../region-filter-panel.component';

describe('RegionFilterPanelComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RegionFilterPanelComponent],
    }).compileComponents();
  });

  it('validates coordinates and radius, applies region filter, and clears via DOM', async () => {
    const fixture = TestBed.createComponent(RegionFilterPanelComponent);
    const appliedFilters: RegionFilter[] = [];
    let clearedCount = 0;
    fixture.componentInstance.applyFilter.subscribe((filter) => {
      appliedFilters.push(filter);
    });
    fixture.componentInstance.clearFilter.subscribe(() => {
      clearedCount++;
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const modeSelect = fixture.nativeElement.querySelector(
      '[data-testid="region-filter-mode-select"]',
    ) as HTMLSelectElement;
    const latInput = fixture.nativeElement.querySelector(
      '[data-testid="region-filter-lat-input"]',
    ) as HTMLInputElement;
    const lngInput = fixture.nativeElement.querySelector(
      '[data-testid="region-filter-lng-input"]',
    ) as HTMLInputElement;
    const radiusInput = fixture.nativeElement.querySelector(
      '[data-testid="region-filter-radius-input"]',
    ) as HTMLInputElement;
    const unitSelect = fixture.nativeElement.querySelector(
      '[data-testid="region-filter-unit-select"]',
    ) as HTMLSelectElement;
    const applyBtn = fixture.nativeElement.querySelector(
      '[data-testid="region-filter-panel-apply"]',
    ) as HTMLButtonElement;

    expect(modeSelect.value).toBe('coordinates');
    expect(unitSelect.value).toBe('km');
    expect(applyBtn.disabled).toBeTrue();

    // Invalid latitude
    latInput.value = '95';
    latInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="region-filter-error"]')
        ?.textContent,
    ).toContain('Latitude must be between -90 and 90.');
    expect(applyBtn.disabled).toBeTrue();

    // Valid latitude, invalid longitude
    latInput.value = '37.7749';
    latInput.dispatchEvent(new Event('input'));
    lngInput.value = '200';
    lngInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="region-filter-error"]')
        ?.textContent,
    ).toContain('Longitude must be between -180 and 180.');

    // Valid lat/lng, invalid radius
    lngInput.value = '-122.4194';
    lngInput.dispatchEvent(new Event('input'));
    radiusInput.value = '0';
    radiusInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="region-filter-error"]')
        ?.textContent,
    ).toContain('Radius must be greater than 0.');

    // Valid inputs + unit change
    radiusInput.value = '12.5';
    radiusInput.dispatchEvent(new Event('input'));
    unitSelect.value = 'mi';
    unitSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="region-filter-error"]',
      ),
    ).toBeNull();
    expect(applyBtn.disabled).toBeFalse();

    applyBtn.click();
    fixture.detectChanges();

    expect(appliedFilters).toEqual([
      {
        mode: 'coordinates',
        latitude: 37.7749,
        longitude: -122.4194,
        radius: 12.5,
        unit: 'mi',
      },
    ]);

    // Clear resets fields in DOM
    (
      fixture.nativeElement.querySelector(
        '[data-testid="region-filter-panel-clear"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(clearedCount).toBe(1);
    expect(latInput.value).toBe('');
    expect(unitSelect.value).toBe('km');
  });

  it('hydrates inputs from selectedFilter input in DOM', async () => {
    const fixture = TestBed.createComponent(RegionFilterPanelComponent);
    fixture.componentRef.setInput('selectedFilter', {
      mode: 'coordinates',
      latitude: 35.6895,
      longitude: 139.6917,
      radius: 500,
      unit: 'm',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      (
        fixture.nativeElement.querySelector(
          '[data-testid="region-filter-lat-input"]',
        ) as HTMLInputElement
      ).value,
    ).toBe('35.6895');
    expect(
      (
        fixture.nativeElement.querySelector(
          '[data-testid="region-filter-lng-input"]',
        ) as HTMLInputElement
      ).value,
    ).toBe('139.6917');
    expect(
      (
        fixture.nativeElement.querySelector(
          '[data-testid="region-filter-radius-input"]',
        ) as HTMLInputElement
      ).value,
    ).toBe('500');
    expect(
      (
        fixture.nativeElement.querySelector(
          '[data-testid="region-filter-unit-select"]',
        ) as HTMLSelectElement
      ).value,
    ).toBe('m');
  });
});
