import { TestBed } from '@angular/core/testing';

import { DateFilterPanelComponent } from '../date-filter-panel.component';

describe('DateFilterPanelComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DateFilterPanelComponent],
    }).compileComponents();
  });

  it('defaults to After operator and applies single date filter', () => {
    const fixture = TestBed.createComponent(DateFilterPanelComponent);
    const applySpy = spyOn(fixture.componentInstance.applyFilter, 'emit');
    fixture.detectChanges();

    expect(fixture.componentInstance.operator()).toBe('after');
    expect(fixture.componentInstance.canApply()).toBeFalse();

    // Guard against apply when invalid/empty
    fixture.componentInstance.onApply();
    expect(applySpy).not.toHaveBeenCalled();

    // Update via single calendar change event
    fixture.componentInstance.onSingleCalendarChange({
      target: { value: '2025-03-10' },
    } as unknown as Event);
    fixture.detectChanges();

    expect(fixture.componentInstance.canApply()).toBeTrue();
    fixture.nativeElement
      .querySelector('[data-testid="date-filter-panel-apply"]')
      .click();

    expect(applySpy).toHaveBeenCalledWith({
      operator: 'after',
      startDate: '2025-03-10',
    });

    // Fallback when target.value is undefined
    fixture.componentInstance.onSingleCalendarChange({
      target: {},
    } as unknown as Event);
    expect(fixture.componentInstance.firstDate()).toBe('');
  });

  it('supports Before operator and restores selected Before filter', () => {
    const fixture = TestBed.createComponent(DateFilterPanelComponent);
    const applySpy = spyOn(fixture.componentInstance.applyFilter, 'emit');
    fixture.componentRef.setInput('selectedFilter', {
      operator: 'before',
      endDate: '2025-08-20',
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.operator()).toBe('before');
    expect(fixture.componentInstance.firstDate()).toBe('2025-08-20');

    fixture.componentInstance.onApply();
    expect(applySpy).toHaveBeenCalledWith({
      operator: 'before',
      endDate: '2025-08-20',
    });

    // Handles before filter with undefined endDate
    fixture.componentRef.setInput('selectedFilter', { operator: 'before' });
    fixture.detectChanges();
    expect(fixture.componentInstance.firstDate()).toBe('');
  });

  it('supports Between operator, calendar range change, validation errors, and Clear', () => {
    const fixture = TestBed.createComponent(DateFilterPanelComponent);
    const applySpy = spyOn(fixture.componentInstance.applyFilter, 'emit');
    const clearSpy = spyOn(fixture.componentInstance.clearFilter, 'emit');
    fixture.detectChanges();

    // Switch to Between
    fixture.componentInstance.onOperatorChange('between');
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="date-filter-start-input"]',
      ),
    ).toBeTruthy();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="date-filter-end-input"]',
      ),
    ).toBeTruthy();

    // Invalid date format
    fixture.componentInstance.firstDate.set('bad');
    fixture.componentInstance.secondDate.set('2025-05-01');
    expect(fixture.componentInstance.validationError()).toBe(
      'Please enter valid dates.',
    );

    // Inverted range
    fixture.componentInstance.firstDate.set('2025-06-01');
    fixture.componentInstance.secondDate.set('2025-05-01');
    expect(fixture.componentInstance.validationError()).toBe(
      'Start date must be on or before end date.',
    );
    expect(fixture.componentInstance.canApply()).toBeFalse();

    // Calendar range event
    fixture.componentInstance.onRangeCalendarChange({
      target: { value: '2025-01-01/2025-05-01' },
    } as unknown as Event);
    fixture.detectChanges();
    expect(fixture.componentInstance.callyRangeValue()).toBe(
      '2025-01-01/2025-05-01',
    );
    expect(fixture.componentInstance.canApply()).toBeTrue();

    fixture.componentInstance.onApply();
    expect(applySpy).toHaveBeenCalledWith({
      operator: 'between',
      startDate: '2025-01-01',
      endDate: '2025-05-01',
    });

    // Empty calendar range fallback
    fixture.componentInstance.onRangeCalendarChange({
      target: {},
    } as unknown as Event);
    expect(fixture.componentInstance.firstDate()).toBe('');
    expect(fixture.componentInstance.secondDate()).toBe('');

    // Switching back to after clears secondDate & validates bad single date
    fixture.componentInstance.onOperatorChange('after');
    fixture.componentInstance.firstDate.set('not-a-date');
    expect(fixture.componentInstance.validationError()).toBe(
      'Please enter a valid date.',
    );

    // Restore selected between filter
    fixture.componentRef.setInput('selectedFilter', {
      operator: 'between',
    });
    fixture.detectChanges();
    expect(fixture.componentInstance.firstDate()).toBe('');
    expect(fixture.componentInstance.secondDate()).toBe('');

    // Clear
    fixture.nativeElement
      .querySelector('[data-testid="date-filter-panel-clear"]')
      .click();
    expect(clearSpy).toHaveBeenCalled();
  });
});
