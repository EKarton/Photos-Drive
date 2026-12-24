import { CommonModule } from '@angular/common';
import { Component, computed, input, output, signal } from '@angular/core';

import { DateFilterPanelComponent } from './date-filter-panel/date-filter-panel.component';
import { FilterPopoverComponent } from './filter-popover/filter-popover.component';
import { FolderFilterPanelComponent } from './folder-filter-panel/folder-filter-panel.component';
import { FolderTreeStore } from './folder-filter-panel/folder-tree.store';
import {
  DateFilter,
  FolderFilter,
  formatDateChipSummary,
  formatRegionChipSummary,
  hasActiveFilters,
  PhotosFilterState,
  RegionFilter,
} from './photos-filter.model';
import { RegionFilterPanelComponent } from './region-filter-panel/region-filter-panel.component';

export type ActiveFilterPopoverKey = 'folder' | 'date' | 'region';

@Component({
  standalone: true,
  selector: 'app-photos-filter-bar',
  imports: [
    CommonModule,
    FilterPopoverComponent,
    FolderFilterPanelComponent,
    DateFilterPanelComponent,
    RegionFilterPanelComponent,
  ],
  providers: [FolderTreeStore],
  host: {
    class: 'block max-w-full',
  },
  templateUrl: './photos-filter-bar.component.html',
})
export class PhotosFilterBarComponent {
  readonly filters = input.required<PhotosFilterState>();
  readonly overlay = input<boolean>(false);
  readonly filtersChange = output<PhotosFilterState>();

  readonly openPopover = signal<ActiveFilterPopoverKey | null>(null);

  readonly anyFilterActive = computed(() => hasActiveFilters(this.filters()));

  readonly folderValueLabel = computed(() => {
    const folder = this.filters().folder;
    return folder ? (folder.path ?? folder.albumName) : '';
  });

  readonly dateSummary = computed(() => {
    const date = this.filters().date;
    return date
      ? formatDateChipSummary(date)
      : { operatorLabel: '', valueLabel: '' };
  });

  readonly regionSummary = computed(() => {
    const region = this.filters().region;
    return region
      ? formatRegionChipSummary(region)
      : { operatorLabel: '', valueLabel: '' };
  });

  setPopoverOpen(key: ActiveFilterPopoverKey, isOpen: boolean): void {
    if (isOpen) {
      this.openPopover.set(key);
    } else if (this.openPopover() === key) {
      this.openPopover.set(null);
    }
  }

  onApplyFolder(folder: FolderFilter): void {
    this.openPopover.set(null);
    this.filtersChange.emit({ ...this.filters(), folder });
  }

  onClearFolder(): void {
    this.openPopover.set(null);
    this.filtersChange.emit({ ...this.filters(), folder: undefined });
  }

  onApplyDate(date: DateFilter): void {
    this.openPopover.set(null);
    this.filtersChange.emit({ ...this.filters(), date });
  }

  onClearDate(): void {
    this.openPopover.set(null);
    this.filtersChange.emit({ ...this.filters(), date: undefined });
  }

  onApplyRegion(region: RegionFilter): void {
    this.openPopover.set(null);
    this.filtersChange.emit({ ...this.filters(), region });
  }

  onClearRegion(): void {
    this.openPopover.set(null);
    this.filtersChange.emit({ ...this.filters(), region: undefined });
  }

  onClearAll(): void {
    this.openPopover.set(null);
    this.filtersChange.emit({});
  }
}
