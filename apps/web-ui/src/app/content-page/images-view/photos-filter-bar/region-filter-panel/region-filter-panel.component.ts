import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import {
  DistanceUnit,
  RegionFilter,
  RegionFilterMode,
} from '../photos-filter.model';

@Component({
  standalone: true,
  selector: 'app-region-filter-panel',
  imports: [CommonModule, FormsModule],
  templateUrl: './region-filter-panel.component.html',
})
export class RegionFilterPanelComponent {
  readonly selectedFilter = input<RegionFilter | undefined>();
  readonly applyFilter = output<RegionFilter>();
  readonly clearFilter = output<void>();

  readonly mode = signal<RegionFilterMode>('coordinates');
  readonly latitudeInput = signal<string>('');
  readonly longitudeInput = signal<string>('');
  readonly radiusInput = signal<string>('');
  readonly unit = signal<DistanceUnit>('km');

  readonly validationError = computed<string | null>(() => {
    const rawLat = this.latitudeInput().trim();
    const rawLng = this.longitudeInput().trim();
    const rawRadius = this.radiusInput().trim();

    if (rawLat !== '') {
      const lat = Number(rawLat);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return 'Latitude must be between -90 and 90.';
      }
    }

    if (rawLng !== '') {
      const lng = Number(rawLng);
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
        return 'Longitude must be between -180 and 180.';
      }
    }

    if (rawRadius !== '') {
      const radius = Number(rawRadius);
      if (!Number.isFinite(radius) || radius <= 0) {
        return 'Radius must be greater than 0.';
      }
    }

    return null;
  });

  readonly canApply = computed<boolean>(() => {
    if (this.validationError()) {
      return false;
    }

    return Boolean(
      this.latitudeInput().trim() &&
        this.longitudeInput().trim() &&
        this.radiusInput().trim(),
    );
  });

  constructor() {
    effect(() => {
      const current = this.selectedFilter();
      if (!current) {
        this.mode.set('coordinates');
        this.latitudeInput.set('');
        this.longitudeInput.set('');
        this.radiusInput.set('');
        this.unit.set('km');
        return;
      }

      this.mode.set(current.mode);
      this.latitudeInput.set(String(current.latitude));
      this.longitudeInput.set(String(current.longitude));
      this.radiusInput.set(String(current.radius));
      this.unit.set(current.unit);
    });
  }

  onClear(): void {
    this.mode.set('coordinates');
    this.latitudeInput.set('');
    this.longitudeInput.set('');
    this.radiusInput.set('');
    this.unit.set('km');
    this.clearFilter.emit();
  }

  onApply(): void {
    if (!this.canApply()) {
      return;
    }

    this.applyFilter.emit({
      mode: this.mode(),
      latitude: Number(this.latitudeInput().trim()),
      longitude: Number(this.longitudeInput().trim()),
      radius: Number(this.radiusInput().trim()),
      unit: this.unit(),
    });
  }
}
