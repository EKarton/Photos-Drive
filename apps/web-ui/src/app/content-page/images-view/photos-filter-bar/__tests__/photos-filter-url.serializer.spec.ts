import {
  deserializeFiltersFromQueryParams,
  serializeFiltersToQueryParams,
} from '../photos-filter-url.serializer';

describe('photos-filter-url.serializer', () => {
  it('serializes empty filters to null query params', () => {
    expect(serializeFiltersToQueryParams({})).toEqual({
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
    });
  });

  it('round-trips folder, between date, and region filters', () => {
    const serialized = serializeFiltersToQueryParams({
      folder: { albumId: 'c1:a1', albumName: 'Japan', path: 'Trips / Japan' },
      date: {
        operator: 'between',
        startDate: '2025-01-01',
        endDate: '2025-06-30',
      },
      region: {
        mode: 'coordinates',
        latitude: 35.6895,
        longitude: 139.6917,
        radius: 15,
        unit: 'mi',
      },
    });

    expect(serialized).toEqual({
      albumId: 'c1:a1',
      albumName: 'Trips / Japan',
      dateOp: 'between',
      dateStart: '2025-01-01',
      dateEnd: '2025-06-30',
      regionMode: 'coordinates',
      lat: '35.6895',
      lng: '139.6917',
      radius: '15',
      unit: 'mi',
    });

    expect(deserializeFiltersFromQueryParams(serialized)).toEqual({
      folder: {
        albumId: 'c1:a1',
        albumName: 'Trips / Japan',
        path: 'Trips / Japan',
      },
      date: {
        operator: 'between',
        startDate: '2025-01-01',
        endDate: '2025-06-30',
      },
      region: {
        mode: 'coordinates',
        latitude: 35.6895,
        longitude: 139.6917,
        radius: 15,
        unit: 'mi',
      },
    });
  });

  it('serializes folder using albumName when path is omitted', () => {
    const serialized = serializeFiltersToQueryParams({
      folder: { albumId: 'c1:a1', albumName: 'Japan' },
    });
    expect(serialized['albumName']).toBe('Japan');
  });

  it('deserializes folder with fallback name, after/before dates, and default km unit', () => {
    expect(
      deserializeFiltersFromQueryParams({
        albumId: 'c1:a1',
        dateOp: 'after',
        dateStart: '2025-01-01',
        lat: '37.77',
        lng: '-122.41',
        radius: '10',
        unit: 'invalid-unit',
      }),
    ).toEqual({
      folder: { albumId: 'c1:a1', albumName: 'c1:a1', path: 'c1:a1' },
      date: { operator: 'after', startDate: '2025-01-01' },
      region: {
        mode: 'coordinates',
        latitude: 37.77,
        longitude: -122.41,
        radius: 10,
        unit: 'km',
      },
    });

    expect(
      deserializeFiltersFromQueryParams({
        dateOp: 'before',
        dateEnd: '2025-05-05',
      }),
    ).toEqual({
      date: { operator: 'before', endDate: '2025-05-05' },
    });
  });

  it('ignores malformed or invalid query params safely', () => {
    expect(
      deserializeFiltersFromQueryParams({
        albumId: '   ',
        dateOp: 'unknown',
        lat: '95',
        lng: '0',
        radius: '10',
      }),
    ).toEqual({});

    expect(
      deserializeFiltersFromQueryParams({
        dateOp: 'after',
        dateStart: 'bad-date',
      }),
    ).toEqual({});

    expect(
      deserializeFiltersFromQueryParams({
        dateOp: 'before',
        dateEnd: 'bad-date',
      }),
    ).toEqual({});

    expect(
      deserializeFiltersFromQueryParams({
        dateOp: 'between',
        dateStart: '2025-12-01',
        dateEnd: '2025-01-01',
      }),
    ).toEqual({});

    expect(
      deserializeFiltersFromQueryParams({
        albumId: 123 as unknown as string,
      }),
    ).toEqual({});
  });
});
