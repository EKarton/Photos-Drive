import { ListMediaItemsLocationRange } from '../../services/web-api/types/list-media-items';

export interface FolderFilter {
  albumId: string;
  albumName: string;
  path?: string;
}

export type DateFilterOperator = 'after' | 'before' | 'between';

export interface DateFilter {
  operator: DateFilterOperator;
  startDate?: string;
  endDate?: string;
}

/** Extensible region filter mode (future: add 'place' for city/place lookup). */
export type RegionFilterMode = 'coordinates';

export type DistanceUnit = 'm' | 'km' | 'mi';

export interface RegionFilter {
  mode: RegionFilterMode;
  latitude: number;
  longitude: number;
  radius: number;
  unit: DistanceUnit;
}

export interface PhotosFilterState {
  folder?: FolderFilter;
  date?: DateFilter;
  region?: RegionFilter;
}

export interface PhotosApiFilterParams {
  albumId?: string;
  includeSubAlbums?: boolean;
  earliestDateTaken?: Date;
  latestDateTaken?: Date;
  locationRange?: ListMediaItemsLocationRange;
}

export const METERS_PER_KILOMETER = 1000;
export const METERS_PER_MILE = 1609.344;

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function hasActiveFilters(state: PhotosFilterState): boolean {
  return Boolean(state.folder || state.date || state.region);
}

export function isValidDateString(value: string): boolean {
  const match = ISO_DATE_REGEX.exec(value);
  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);

  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

export function parseLocalDateBoundary(
  dateStr: string,
  boundary: 'start' | 'end',
): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  if (boundary === 'start') {
    return new Date(year, month - 1, day, 0, 0, 0, 0);
  }
  return new Date(year, month - 1, day, 23, 59, 59, 999);
}

export function convertDistanceToMeters(
  radius: number,
  unit: DistanceUnit,
): number {
  switch (unit) {
    case 'km':
      return radius * METERS_PER_KILOMETER;
    case 'mi':
      return radius * METERS_PER_MILE;
    case 'm':
      return radius;
  }
}

export function toApiFilterParams(
  state: PhotosFilterState,
): PhotosApiFilterParams {
  const params: PhotosApiFilterParams = {};

  if (state.folder) {
    params.albumId = state.folder.albumId;
    params.includeSubAlbums = true;
  }

  if (state.date) {
    if (state.date.operator === 'after' && state.date.startDate) {
      params.earliestDateTaken = parseLocalDateBoundary(
        state.date.startDate,
        'start',
      );
    } else if (state.date.operator === 'before' && state.date.endDate) {
      params.latestDateTaken = parseLocalDateBoundary(
        state.date.endDate,
        'end',
      );
    } else if (
      state.date.operator === 'between' &&
      state.date.startDate &&
      state.date.endDate
    ) {
      params.earliestDateTaken = parseLocalDateBoundary(
        state.date.startDate,
        'start',
      );
      params.latestDateTaken = parseLocalDateBoundary(
        state.date.endDate,
        'end',
      );
    }
  }

  if (state.region) {
    params.locationRange = {
      latitude: state.region.latitude,
      longitude: state.region.longitude,
      range: convertDistanceToMeters(state.region.radius, state.region.unit),
    };
  }

  return params;
}

export function formatDateChipSummary(filter: DateFilter): {
  operatorLabel: string;
  valueLabel: string;
} {
  if (filter.operator === 'after') {
    return {
      operatorLabel: 'AFTER',
      valueLabel: filter.startDate ?? '',
    };
  }
  if (filter.operator === 'before') {
    return {
      operatorLabel: 'BEFORE',
      valueLabel: filter.endDate ?? '',
    };
  }
  return {
    operatorLabel: 'BETWEEN',
    valueLabel: `${filter.startDate ?? ''} – ${filter.endDate ?? ''}`,
  };
}

export function formatRegionChipSummary(filter: RegionFilter): {
  operatorLabel: string;
  valueLabel: string;
} {
  const lat = Number(filter.latitude.toFixed(4));
  const lng = Number(filter.longitude.toFixed(4));
  return {
    operatorLabel: 'WITHIN',
    valueLabel: `${lat}, ${lng} · ${filter.radius} ${filter.unit}`,
  };
}
