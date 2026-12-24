import { BreakpointObserver, BreakpointState } from '@angular/cdk/layout';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';

import { FilterPopoverComponent } from '../filter-popover.component';

describe('FilterPopoverComponent', () => {
  let breakpoint$: BehaviorSubject<BreakpointState>;

  beforeEach(async () => {
    breakpoint$ = new BehaviorSubject<BreakpointState>({
      matches: false,
      breakpoints: {},
    });

    await TestBed.configureTestingModule({
      imports: [FilterPopoverComponent],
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

  it('opens and closes desktop popover on trigger click and emits cleared', () => {
    const fixture = TestBed.createComponent(FilterPopoverComponent);
    fixture.componentRef.setInput('label', 'Date');
    fixture.componentRef.setInput('panelTitle', 'Filter by Date');
    fixture.componentRef.setInput('testIdPrefix', 'date');
    fixture.componentRef.setInput('isActive', false);
    fixture.detectChanges();

    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-trigger"]',
    );
    trigger.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.isOpen()).toBeTrue();

    fixture.componentInstance.close();
    fixture.detectChanges();
    expect(fixture.componentInstance.isOpen()).toBeFalse();

    // Activate chip with operator & value and click trailing clear button
    fixture.componentRef.setInput('isActive', true);
    fixture.componentRef.setInput('operatorLabel', 'AFTER');
    fixture.componentRef.setInput('valueLabel', '2025-01-01');
    fixture.detectChanges();

    const clearSpy = spyOn(fixture.componentInstance.cleared, 'emit');
    const clearBtn: HTMLButtonElement = fixture.nativeElement.querySelector(
      '[data-testid="date-filter-clear"]',
    );
    clearBtn.click();
    fixture.detectChanges();

    expect(clearSpy).toHaveBeenCalled();
    expect(fixture.componentInstance.isOpen()).toBeFalse();
  });

  it('renders mobile modal bottom sheet when viewport matches mobile breakpoint', () => {
    breakpoint$.next({ matches: true, breakpoints: {} });

    const fixture = TestBed.createComponent(FilterPopoverComponent);
    fixture.componentRef.setInput('label', 'Folder');
    fixture.componentRef.setInput('panelTitle', 'Filter by Folder');
    fixture.componentRef.setInput('testIdPrefix', 'folder');
    fixture.detectChanges();

    fixture.componentInstance.toggle();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-mobile-modal"]',
      ),
    ).toBeTruthy();

    fixture.componentInstance.close();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-mobile-modal"]',
      ),
    ).toBeNull();
  });

  it('applies map overlay styling when overlay input is true', () => {
    const fixture = TestBed.createComponent(FilterPopoverComponent);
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
