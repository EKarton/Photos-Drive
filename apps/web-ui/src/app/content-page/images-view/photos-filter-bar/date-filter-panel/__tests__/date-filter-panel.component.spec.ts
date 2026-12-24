import { CommonModule } from '@angular/common';
import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { DateFilter } from '../../photos-filter.model';
import { DateFilterPanelComponent } from '../date-filter-panel.component';

@Component({
  standalone: true,
  selector: 'app-date-filter-panel-test-host',
  imports: [CommonModule, DateFilterPanelComponent],
  template: `
    <app-date-filter-panel
      [selectedFilter]="selectedFilter()"
      (applyFilter)="appliedFilter.set($event)"
      (clearFilter)="clearedCount.set(clearedCount() + 1)"
    />
    <div data-testid="applied-filter">{{ appliedFilter() | json }}</div>
    <div data-testid="cleared-count">{{ clearedCount() }}</div>
  `,
})
class DateFilterPanelTestHostComponent {
  readonly selectedFilter = input<DateFilter | undefined>();
  readonly appliedFilter = signal<DateFilter | null>(null);
  readonly clearedCount = signal(0);
}

describe('DateFilterPanelComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DateFilterPanelTestHostComponent],
    }).compileComponents();
  });

  it('defaults to After operator and applies single date filter via DOM', async () => {
    const fixture = TestBed.createComponent(DateFilterPanelTestHostComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const operatorSelect = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-operator-select"]',
    ) as HTMLSelectElement;
    const applyBtn = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-panel-apply"]',
    ) as HTMLButtonElement;

    expect(operatorSelect.value).toBe('after');
    expect(applyBtn.disabled).toBeTrue();

    // Update via single calendar DOM change event
    const singleCalendar = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-calendar-single"]',
    ) as HTMLElement & { value: string };
    singleCalendar.value = '2025-03-10';
    singleCalendar.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const singleInput = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-single-input"]',
    ) as HTMLInputElement;
    expect(singleInput.value).toBe('2025-03-10');
    expect(applyBtn.disabled).toBeFalse();

    applyBtn.click();
    fixture.detectChanges();

    expect(
      JSON.parse(
        fixture.nativeElement.querySelector('[data-testid="applied-filter"]')
          .textContent,
      ),
    ).toEqual({
      operator: 'after',
      startDate: '2025-03-10',
    });
  });

  it('supports Before operator and restores selected Before filter in DOM', async () => {
    const fixture = TestBed.createComponent(DateFilterPanelTestHostComponent);
    fixture.componentRef.setInput('selectedFilter', {
      operator: 'before',
      endDate: '2025-08-20',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const operatorSelect = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-operator-select"]',
    ) as HTMLSelectElement;
    const singleInput = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-single-input"]',
    ) as HTMLInputElement;
    const applyBtn = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-panel-apply"]',
    ) as HTMLButtonElement;

    expect(operatorSelect.value).toBe('before');
    expect(singleInput.value).toBe('2025-08-20');

    applyBtn.click();
    fixture.detectChanges();
    expect(
      JSON.parse(
        fixture.nativeElement.querySelector('[data-testid="applied-filter"]')
          .textContent,
      ),
    ).toEqual({
      operator: 'before',
      endDate: '2025-08-20',
    });

    // Handles before filter with undefined endDate
    fixture.componentRef.setInput('selectedFilter', { operator: 'before' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(singleInput.value).toBe('');
    expect(applyBtn.disabled).toBeTrue();
  });

  it('supports Between operator, calendar range change, validation error, and Clear via DOM', async () => {
    const fixture = TestBed.createComponent(DateFilterPanelTestHostComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    const operatorSelect = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-operator-select"]',
    ) as HTMLSelectElement;
    const applyBtn = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-panel-apply"]',
    ) as HTMLButtonElement;

    // Switch to Between via select element
    operatorSelect.value = 'between';
    operatorSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const startInput = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-start-input"]',
    ) as HTMLInputElement;
    const endInput = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-end-input"]',
    ) as HTMLInputElement;
    expect(startInput).toBeTruthy();
    expect(endInput).toBeTruthy();

    // Inverted range via DOM date inputs
    startInput.value = '2025-06-01';
    startInput.dispatchEvent(new Event('input'));
    endInput.value = '2025-05-01';
    endInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="date-filter-error"]')
        ?.textContent,
    ).toContain('Start date must be on or before end date.');
    expect(applyBtn.disabled).toBeTrue();

    // Valid range via calendar-range DOM event
    const rangeCalendar = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-calendar-range"]',
    ) as HTMLElement & { value: string };
    rangeCalendar.value = '2025-01-01/2025-05-01';
    rangeCalendar.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(rangeCalendar.getAttribute('value')).toBe('2025-01-01/2025-05-01');
    expect(applyBtn.disabled).toBeFalse();

    applyBtn.click();
    fixture.detectChanges();
    expect(
      JSON.parse(
        fixture.nativeElement.querySelector('[data-testid="applied-filter"]')
          .textContent,
      ),
    ).toEqual({
      operator: 'between',
      startDate: '2025-01-01',
      endDate: '2025-05-01',
    });

    // Empty calendar range clears dates
    rangeCalendar.value = '';
    rangeCalendar.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(startInput.value).toBe('');
    expect(endInput.value).toBe('');

    // Switching back to After via select element
    operatorSelect.value = 'after';
    operatorSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="date-filter-single-input"]',
      ),
    ).toBeTruthy();

    // Restore selected between filter without dates
    fixture.componentRef.setInput('selectedFilter', { operator: 'between' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(applyBtn.disabled).toBeTrue();

    // Clear via DOM button
    (
      fixture.nativeElement.querySelector(
        '[data-testid="date-filter-panel-clear"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="cleared-count"]')
        .textContent,
    ).toBe('1');
  });
});
