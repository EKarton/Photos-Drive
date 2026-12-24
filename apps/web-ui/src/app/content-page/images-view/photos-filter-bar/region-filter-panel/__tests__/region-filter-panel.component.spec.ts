import { TestBed } from '@angular/core/testing';

import { RegionFilterPanelComponent } from '../region-filter-panel.component';

describe('RegionFilterPanelComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RegionFilterPanelComponent],
    }).compileComponents();
  });

  it('validates coordinates and radius, applies region filter, and clears', () => {
    const fixture = TestBed.createComponent(RegionFilterPanelComponent);
    const applySpy = spyOn(fixture.componentInstance.applyFilter, 'emit');
    const clearSpy = spyOn(fixture.componentInstance.clearFilter, 'emit');
    fixture.detectChanges();

    expect(fixture.componentInstance.mode()).toBe('coordinates');
    expect(fixture.componentInstance.unit()).toBe('km');
    expect(fixture.componentInstance.canApply()).toBeFalse();

    // Guard when invalid/empty
    fixture.componentInstance.onApply();
    expect(applySpy).not.toHaveBeenCalled();

    // Invalid latitude
    fixture.componentInstance.latitudeInput.set('95');
    expect(fixture.componentInstance.validationError()).toBe(
      'Latitude must be between -90 and 90.',
    );
    expect(fixture.componentInstance.canApply()).toBeFalse();

    // Valid latitude, invalid longitude
    fixture.componentInstance.latitudeInput.set('37.7749');
    fixture.componentInstance.longitudeInput.set('200');
    expect(fixture.componentInstance.validationError()).toBe(
      'Longitude must be between -180 and 180.',
    );

    // Valid lat/lng, invalid radius
    fixture.componentInstance.longitudeInput.set('-122.4194');
    fixture.componentInstance.radiusInput.set('0');
    expect(fixture.componentInstance.validationError()).toBe(
      'Radius must be greater than 0.',
    );

    // Valid inputs + unit change
    fixture.componentInstance.radiusInput.set('12.5');
    fixture.componentInstance.unit.set('mi');
    fixture.detectChanges();

    expect(fixture.componentInstance.validationError()).toBeNull();
    expect(fixture.componentInstance.canApply()).toBeTrue();

    fixture.nativeElement
      .querySelector('[data-testid="region-filter-panel-apply"]')
      .click();

    expect(applySpy).toHaveBeenCalledWith({
      mode: 'coordinates',
      latitude: 37.7749,
      longitude: -122.4194,
      radius: 12.5,
      unit: 'mi',
    });

    // Clear resets fields
    fixture.nativeElement
      .querySelector('[data-testid="region-filter-panel-clear"]')
      .click();
    expect(clearSpy).toHaveBeenCalled();
    expect(fixture.componentInstance.latitudeInput()).toBe('');
    expect(fixture.componentInstance.unit()).toBe('km');
  });

  it('hydrates inputs from selectedFilter input', () => {
    const fixture = TestBed.createComponent(RegionFilterPanelComponent);
    fixture.componentRef.setInput('selectedFilter', {
      mode: 'coordinates',
      latitude: 35.6895,
      longitude: 139.6917,
      radius: 500,
      unit: 'm',
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.latitudeInput()).toBe('35.6895');
    expect(fixture.componentInstance.longitudeInput()).toBe('139.6917');
    expect(fixture.componentInstance.radiusInput()).toBe('500');
    expect(fixture.componentInstance.unit()).toBe('m');
  });
});
