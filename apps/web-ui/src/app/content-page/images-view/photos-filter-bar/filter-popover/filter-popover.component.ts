import { BreakpointObserver } from '@angular/cdk/layout';
import { ConnectedPosition, OverlayModule } from '@angular/cdk/overlay';
import { CommonModule } from '@angular/common';
import {
  Component,
  ElementRef,
  inject,
  input,
  model,
  output,
  ViewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';

const MOBILE_BREAKPOINT_QUERY = '(max-width: 639.98px)';

@Component({
  standalone: true,
  selector: 'app-filter-popover',
  imports: [CommonModule, OverlayModule],
  templateUrl: './filter-popover.component.html',
})
export class FilterPopoverComponent {
  readonly label = input.required<string>();
  readonly panelTitle = input.required<string>();
  readonly testIdPrefix = input.required<string>();
  readonly isActive = input<boolean>(false);
  readonly overlay = input<boolean>(false);
  readonly operatorLabel = input<string>('');
  readonly valueLabel = input<string>('');

  readonly isOpen = model<boolean>(false);
  readonly cleared = output<void>();

  @ViewChild('mobileDialog')
  mobileDialog?: ElementRef<HTMLDialogElement>;

  private readonly breakpointObserver = inject(BreakpointObserver);

  readonly isMobile = toSignal(
    this.breakpointObserver
      .observe(MOBILE_BREAKPOINT_QUERY)
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );

  readonly overlayPositions: ConnectedPosition[] = [
    {
      originX: 'start',
      originY: 'bottom',
      overlayX: 'start',
      overlayY: 'top',
      offsetY: 8,
    },
    {
      originX: 'end',
      originY: 'bottom',
      overlayX: 'end',
      overlayY: 'top',
      offsetY: 8,
    },
    {
      originX: 'start',
      originY: 'top',
      overlayX: 'start',
      overlayY: 'bottom',
      offsetY: -8,
    },
  ];

  toggle(): void {
    this.isOpen.set(!this.isOpen());
  }

  close(): void {
    this.isOpen.set(false);
  }

  onClearClick(event: MouseEvent): void {
    event.stopPropagation();
    this.isOpen.set(false);
    this.cleared.emit();
  }
}
