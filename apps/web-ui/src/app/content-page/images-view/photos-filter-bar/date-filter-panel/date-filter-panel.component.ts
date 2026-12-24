import 'cally';

import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
  CUSTOM_ELEMENTS_SCHEMA,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import {
  DateFilter,
  DateFilterOperator,
  isValidDateString,
} from '../photos-filter.model';

@Component({
  standalone: true,
  selector: 'app-date-filter-panel',
  imports: [CommonModule, FormsModule],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  templateUrl: './date-filter-panel.component.html',
})
export class DateFilterPanelComponent {
  readonly selectedFilter = input<DateFilter | undefined>();
  readonly applyFilter = output<DateFilter>();
  readonly clearFilter = output<void>();

  readonly operator = signal<DateFilterOperator>('after');
  readonly firstDate = signal<string>('');
  readonly secondDate = signal<string>('');

  readonly callyRangeValue = computed(() => {
    const start = this.firstDate();
    const end = this.secondDate();
    return start && end ? `${start}/${end}` : '';
  });

  readonly validationError = computed<string | null>(() => {
    const op = this.operator();
    const first = this.firstDate();
    const second = this.secondDate();

    if (op === 'between') {
      if (!first || !second) {
        return null;
      }
      if (!isValidDateString(first) || !isValidDateString(second)) {
        return 'Please enter valid dates.';
      }
      if (first > second) {
        return 'Start date must be on or before end date.';
      }
      return null;
    }

    if (!first) {
      return null;
    }
    return isValidDateString(first) ? null : 'Please enter a valid date.';
  });

  readonly canApply = computed<boolean>(() => {
    if (this.validationError()) {
      return false;
    }

    const op = this.operator();
    if (op === 'between') {
      return Boolean(this.firstDate() && this.secondDate());
    }
    return Boolean(this.firstDate());
  });

  constructor() {
    effect(() => {
      const current = this.selectedFilter();
      if (!current) {
        this.operator.set('after');
        this.firstDate.set('');
        this.secondDate.set('');
        return;
      }

      this.operator.set(current.operator);
      if (current.operator === 'before') {
        this.firstDate.set(current.endDate ?? '');
        this.secondDate.set('');
      } else {
        this.firstDate.set(current.startDate ?? '');
        this.secondDate.set(current.endDate ?? '');
      }
    });
  }

  onOperatorChange(nextOp: DateFilterOperator): void {
    this.operator.set(nextOp);
    if (nextOp !== 'between') {
      this.secondDate.set('');
    }
  }

  onSingleCalendarChange(event: Event): void {
    const value = (event.target as { value?: string }).value ?? '';
    this.firstDate.set(value);
  }

  onRangeCalendarChange(event: Event): void {
    const value = (event.target as { value?: string }).value ?? '';
    const [start, end] = value.split('/');
    this.firstDate.set(start);
    this.secondDate.set(end ?? '');
  }

  onClear(): void {
    this.operator.set('after');
    this.firstDate.set('');
    this.secondDate.set('');
    this.clearFilter.emit();
  }

  onApply(): void {
    if (!this.canApply()) {
      return;
    }

    const op = this.operator();
    if (op === 'after') {
      this.applyFilter.emit({ operator: 'after', startDate: this.firstDate() });
    } else if (op === 'before') {
      this.applyFilter.emit({ operator: 'before', endDate: this.firstDate() });
    } else {
      this.applyFilter.emit({
        operator: 'between',
        startDate: this.firstDate(),
        endDate: this.secondDate(),
      });
    }
  }
}
