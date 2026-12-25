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

import { DateFilter, DateFilterOperator } from '../photos-filter.model';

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

    if (op === 'between' && first && second && first > second) {
      return 'Start date must be on or before end date.';
    }

    return null;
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

  changeOperator(nextOp: DateFilterOperator): void {
    this.operator.set(nextOp);
    if (nextOp !== 'between') {
      this.secondDate.set('');
    }
  }

  selectSingleCalendarDate(event: Event): void {
    this.firstDate.set((event.target as HTMLInputElement).value);
  }

  selectRangeCalendarDate(event: Event): void {
    const [start, end = ''] = (event.target as HTMLInputElement).value.split(
      '/',
    );
    this.firstDate.set(start);
    this.secondDate.set(end);
  }

  clear(): void {
    this.operator.set('after');
    this.firstDate.set('');
    this.secondDate.set('');
    this.clearFilter.emit();
  }

  apply(): void {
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
