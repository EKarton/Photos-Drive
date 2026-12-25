import {
  convertDistanceToMeters,
  formatDateChipSummary,
  formatRegionChipSummary,
  hasActiveFilters,
  isValidDateString,
  METERS_PER_KILOMETER,
  METERS_PER_MILE,
  parseLocalDateBoundary,
  toApiFilterParams,
} from '../photos-filter.model';

describe('photos-filter.model', () => {
  describe('hasActiveFilters', () => {
    it('returns false when no filters are set', () => {
      expect(hasActiveFilters({})).toBeFalse();
    });

    it('returns true when folder, date, or region filter is set', () => {
      expect(
        hasActiveFilters({ folder: { albumId: 'c1:a1', albumName: 'Trips' } }),
      ).toBeTrue();
      expect(
        hasActiveFilters({
          date: { operator: 'after', startDate: '2025-01-01' },
        }),
      ).toBeTrue();
      expect(
        hasActiveFilters({
          region: {
            mode: 'coordinates',
            latitude: 37,
            longitude: -122,
            radius: 10,
            unit: 'km',
          },
        }),
      ).toBeTrue();
    });
  });

  describe('isValidDateString', () => {
    it('validates real YYYY-MM-DD dates and rejects invalid formats or calendar dates', () => {
      expect(isValidDateString('2025-05-15')).toBeTrue();
      expect(isValidDateString('2024-02-29')).toBeTrue(); // leap year
      expect(isValidDateString('2025-02-29')).toBeFalse(); // non-leap year
      expect(isValidDateString('2025-13-01')).toBeFalse();
      expect(isValidDateString('not-a-date')).toBeFalse();
    });
  });

  describe('parseLocalDateBoundary', () => {
    it('returns start and end of local calendar day', () => {
      const start = parseLocalDateBoundary('2025-06-15', 'start');
      expect(start.getFullYear()).toBe(2025);
      expect(start.getMonth()).toBe(5);
      expect(start.getDate()).toBe(15);
      expect(start.getHours()).toBe(0);
      expect(start.getMinutes()).toBe(0);
      expect(start.getSeconds()).toBe(0);

      const end = parseLocalDateBoundary('2025-06-15', 'end');
      expect(end.getHours()).toBe(23);
      expect(end.getMinutes()).toBe(59);
      expect(end.getSeconds()).toBe(59);
      expect(end.getMilliseconds()).toBe(999);
    });
  });

  describe('convertDistanceToMeters', () => {
    it('converts m, km, and mi accurately', () => {
      expect(convertDistanceToMeters(500, 'm')).toBe(500);
      expect(convertDistanceToMeters(5, 'km')).toBe(5 * METERS_PER_KILOMETER);
      expect(convertDistanceToMeters(2, 'mi')).toBe(2 * METERS_PER_MILE);
    });
  });

  describe('toApiFilterParams', () => {
    it('maps empty filter state to empty params', () => {
      expect(toApiFilterParams({})).toEqual({});
    });

    it('maps folder, after date, and region filters', () => {
      const result = toApiFilterParams({
        folder: { albumId: 'c1:a1', albumName: 'Japan' },
        date: { operator: 'after', startDate: '2025-01-01' },
        region: {
          mode: 'coordinates',
          latitude: 35.6895,
          longitude: 139.6917,
          radius: 5,
          unit: 'km',
        },
      });

      expect(result.albumId).toBe('c1:a1');
      expect(result.includeSubAlbums).toBeTrue();
      expect(result.earliestDateTaken).toEqual(
        parseLocalDateBoundary('2025-01-01', 'start'),
      );
      expect(result.latestDateTaken).toBeUndefined();
      expect(result.locationRange).toEqual({
        latitude: 35.6895,
        longitude: 139.6917,
        range: 5000,
      });
    });

    it('maps before and between date filters', () => {
      const before = toApiFilterParams({
        date: { operator: 'before', endDate: '2025-06-01' },
      });
      expect(before.earliestDateTaken).toBeUndefined();
      expect(before.latestDateTaken).toEqual(
        parseLocalDateBoundary('2025-06-01', 'end'),
      );

      const between = toApiFilterParams({
        date: {
          operator: 'between',
          startDate: '2025-01-01',
          endDate: '2025-06-01',
        },
      });
      expect(between.earliestDateTaken).toEqual(
        parseLocalDateBoundary('2025-01-01', 'start'),
      );
      expect(between.latestDateTaken).toEqual(
        parseLocalDateBoundary('2025-06-01', 'end'),
      );

      // Incomplete date filter safely produces no date bounds
      expect(toApiFilterParams({ date: { operator: 'between' } })).toEqual({});
    });
  });

  describe('chip summaries', () => {
    it('formats date chip summaries for after, before, and between', () => {
      expect(
        formatDateChipSummary({ operator: 'after', startDate: '2025-01-01' }),
      ).toEqual({ operatorLabel: 'AFTER', valueLabel: '2025-01-01' });
      expect(formatDateChipSummary({ operator: 'after' })).toEqual({
        operatorLabel: 'AFTER',
        valueLabel: '',
      });
      expect(
        formatDateChipSummary({ operator: 'before', endDate: '2025-12-31' }),
      ).toEqual({ operatorLabel: 'BEFORE', valueLabel: '2025-12-31' });
      expect(formatDateChipSummary({ operator: 'before' })).toEqual({
        operatorLabel: 'BEFORE',
        valueLabel: '',
      });
      expect(
        formatDateChipSummary({
          operator: 'between',
          startDate: '2025-01-01',
          endDate: '2025-12-31',
        }),
      ).toEqual({
        operatorLabel: 'BETWEEN',
        valueLabel: '2025-01-01 – 2025-12-31',
      });
      expect(formatDateChipSummary({ operator: 'between' })).toEqual({
        operatorLabel: 'BETWEEN',
        valueLabel: ' – ',
      });
    });

    it('formats region chip summary cleanly', () => {
      expect(
        formatRegionChipSummary({
          mode: 'coordinates',
          latitude: 37.774929,
          longitude: -122.419416,
          radius: 10,
          unit: 'km',
        }),
      ).toEqual({
        operatorLabel: 'WITHIN',
        valueLabel: '37.7749, -122.4194 · 10 km',
      });
    });
  });
});
