import { BreakpointObserver, BreakpointState } from '@angular/cdk/layout';
import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';

import { FilterPopoverComponent } from '../filter-popover.component';

@Component({
  standalone: true,
  selector: 'app-filter-popover-test-host',
  imports: [FilterPopoverComponent],
  template: `
    <app-filter-popover
      [label]="label()"
      [panelTitle]="panelTitle()"
      [testIdPrefix]="testIdPrefix()"
      [isActive]="isActive()"
      [overlay]="overlay()"
      [operatorLabel]="operatorLabel()"
      [valueLabel]="valueLabel()"
      (cleared)="clearedCount.set(clearedCount() + 1)"
    >
      <div data-testid="popover-body-content">Filter body</div>
    </app-filter-popover>
    <span data-testid="cleared-count">{{ clearedCount() }}</span>
  `,
})
class FilterPopoverTestHostComponent {
  readonly label = input<string>('Date');
  readonly panelTitle = input<string>('Filter by Date');
  readonly testIdPrefix = input<string>('date');
  readonly isActive = input<boolean>(false);
  readonly overlay = input<boolean>(false);
  readonly operatorLabel = input<string>('');
  readonly valueLabel = input<string>('');
  readonly clearedCount = signal(0);
}

describe('FilterPopoverComponent', () => {
  let breakpoint$: BehaviorSubject<BreakpointState>;

  beforeEach(async () => {
    breakpoint$ = new BehaviorSubject<BreakpointState>({
      matches: false,
      breakpoints: {},
    });

    await TestBed.configureTestingModule({
      imports: [FilterPopoverTestHostComponent],
      providers: [
        {
          provide: BreakpointObserver,
          useValue: {
            observe: () => breakpoint$.asObservable(),
          },
        },
      ],
    }).compileComponents();
  });

  it('opens and closes desktop popover on trigger/close click and emits cleared via DOM', () => {
    const fixture = TestBed.createComponent(FilterPopoverTestHostComponent);
    fixture.detectChanges();

    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-trigger"]',
    );
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(
      document.querySelector('[data-testid="date-filter-popover"]'),
    ).toBeTruthy();

    (
      document.querySelector(
        '[aria-label="Close filter menu"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(
      document.querySelector('[data-testid="date-filter-popover"]'),
    ).toBeNull();

    // Activate chip with operator & value and click trailing clear button
    fixture.componentRef.setInput('isActive', true);
    fixture.componentRef.setInput('operatorLabel', 'AFTER');
    fixture.componentRef.setInput('valueLabel', '2025-01-01');
    fixture.detectChanges();

    expect(trigger.textContent).toContain('AFTER');
    expect(trigger.textContent).toContain('2025-01-01');

    const clearBtn: HTMLButtonElement = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-clear"]',
    );
    clearBtn.click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="cleared-count"]')
        .textContent,
    ).toBe('1');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders and closes mobile modal bottom sheet when viewport matches mobile breakpoint', () => {
    breakpoint$.next({ matches: true, breakpoints: {} });

    const fixture = TestBed.createComponent(FilterPopoverTestHostComponent);
    fixture.componentRef.setInput('label', 'Folder');
    fixture.componentRef.setInput('panelTitle', 'Filter by Folder');
    fixture.componentRef.setInput('testIdPrefix', 'folder');
    fixture.detectChanges();

    (
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-trigger"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-mobile-modal"]',
      ),
    ).toBeTruthy();

    (
      fixture.nativeElement.querySelector(
        '[aria-label="Close filter menu"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-mobile-modal"]',
      ),
    ).toBeNull();
  });

  it('applies map overlay styling when overlay input is true', () => {
    const fixture = TestBed.createComponent(FilterPopoverTestHostComponent);
    fixture.componentRef.setInput('label', 'Region');
    fixture.componentRef.setInput('panelTitle', 'Filter by Region');
    fixture.componentRef.setInput('testIdPrefix', 'region');
    fixture.componentRef.setInput('overlay', true);
    fixture.componentRef.setInput('isActive', false);
    fixture.detectChanges();

    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector(
      '[data-testid="region-filter-trigger"]',
    );
    expect(trigger.className).toContain('text-xs');

    fixture.componentRef.setInput('isActive', true);
    fixture.componentRef.setInput('operatorLabel', 'WITHIN');
    fixture.componentRef.setInput('valueLabel', '10 km');
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="region-filter-clear"]',
      ),
    ).toBeTruthy();
  });
});
