import { Params } from '@angular/router';

import {
  DateFilter,
  DateFilterOperator,
  DistanceUnit,
  isValidDateString,
  PhotosFilterState,
  RegionFilter,
} from './photos-filter.model';

const VALID_DATE_OPERATORS = new Set<DateFilterOperator>([
  'after',
  'before',
  'between',
]);

const VALID_DISTANCE_UNITS = new Set<DistanceUnit>(['m', 'km', 'mi']);

export function serializeFiltersToQueryParams(
  state: PhotosFilterState,
): Params {
  const params: Params = {
    albumId: null,
    albumName: null,
    dateOp: null,
    dateStart: null,
    dateEnd: null,
    regionMode: null,
    lat: null,
    lng: null,
    radius: null,
    unit: null,
  };

  if (state.folder) {
    params['albumId'] = state.folder.albumId;
    params['albumName'] = state.folder.path || state.folder.albumName;
  }

  if (state.date) {
    params['dateOp'] = state.date.operator;
    if (state.date.startDate) {
      params['dateStart'] = state.date.startDate;
    }
    if (state.date.endDate) {
      params['dateEnd'] = state.date.endDate;
    }
  }

  if (state.region) {
    params['regionMode'] = state.region.mode;
    params['lat'] = String(state.region.latitude);
    params['lng'] = String(state.region.longitude);
    params['radius'] = String(state.region.radius);
    params['unit'] = state.region.unit;
  }

  return params;
}

export function deserializeFiltersFromQueryParams(
  params: Params,
): PhotosFilterState {
  const state: PhotosFilterState = {};

  const albumId = asNonEmptyString(params['albumId']);
  if (albumId) {
    const albumName = asNonEmptyString(params['albumName']) ?? albumId;
    state.folder = {
      albumId,
      albumName,
      path: albumName,
    };
  }

  const date = parseDateFilter(params);
  if (date) {
    state.date = date;
  }

  const region = parseRegionFilter(params);
  if (region) {
    state.region = region;
  }

  return state;
}

function parseDateFilter(params: Params): DateFilter | undefined {
  const rawOp = asNonEmptyString(params['dateOp']);
  if (!rawOp || !VALID_DATE_OPERATORS.has(rawOp as DateFilterOperator)) {
    return undefined;
  }

  const operator = rawOp as DateFilterOperator;
  const startDate = asNonEmptyString(params['dateStart']);
  const endDate = asNonEmptyString(params['dateEnd']);

  if (operator === 'after') {
    if (startDate && isValidDateString(startDate)) {
      return { operator, startDate };
    }
    return undefined;
  }

  if (operator === 'before') {
    if (endDate && isValidDateString(endDate)) {
      return { operator, endDate };
    }
    return undefined;
  }

  if (
    startDate &&
    endDate &&
    isValidDateString(startDate) &&
    isValidDateString(endDate) &&
    startDate <= endDate
  ) {
    return { operator, startDate, endDate };
  }

  return undefined;
}

function parseRegionFilter(params: Params): RegionFilter | undefined {
  const rawLat = asNonEmptyString(params['lat']);
  const rawLng = asNonEmptyString(params['lng']);
  const rawRadius = asNonEmptyString(params['radius']);

  if (!rawLat || !rawLng || !rawRadius) {
    return undefined;
  }

  const latitude = Number(rawLat);
  const longitude = Number(rawLng);
  const radius = Number(rawRadius);

  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180 ||
    !Number.isFinite(radius) ||
    radius <= 0
  ) {
    return undefined;
  }

  const rawUnit = asNonEmptyString(params['unit']);
  const unit: DistanceUnit =
    rawUnit && VALID_DISTANCE_UNITS.has(rawUnit as DistanceUnit)
      ? (rawUnit as DistanceUnit)
      : 'km';

  return {
    mode: 'coordinates',
    latitude,
    longitude,
    radius,
    unit,
  };
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
