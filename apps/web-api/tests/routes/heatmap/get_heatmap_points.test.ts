import express from 'express';
import { mock } from 'jest-mock-extended';
import request from 'supertest';
import getHeatmapPoints from '../../../src/routes/heatmap/get_heatmap_points';
import { AlbumId } from '../../../src/services/core/albums/Albums';
import { AlbumsStore } from '../../../src/services/core/albums/BaseAlbumsStore';
import {
  HeatmapGenerator,
  HeatmapPoint
} from '../../../src/services/features/maps/HeatmapGenerator';
import { fakeAuthEnv, generateTestToken } from '../utils/auth';
import { setupTestEnv } from '../utils/env';

const MOCK_ROOT_ALBUM_ID: AlbumId = {
  clientId: 'albumClient1',
  objectId: 'albumObject0'
};

describe('Heatmap Router', () => {
  let cleanupTestEnvFn = () => {};
  let token = '';

  beforeEach(async () => {
    jest.resetModules();
    cleanupTestEnvFn = setupTestEnv({ ...fakeAuthEnv });
    token = await generateTestToken();
  });

  afterEach(() => {
    cleanupTestEnvFn();
  });

  it('returns 200 and correct heatmap points', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    mockHeatmapGenerator.getHeatmapForTile.mockResolvedValue({
      points: [
        {
          cellId: 'abc123',
          count: 5,
          latitude: 37.7749,
          longitude: -122.4194,
          sampledMediaItemId: { clientId: 'mediaClient1', objectId: 'media1' }
        } as HeatmapPoint
      ]
    });
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const res = await request(app)
      .get('/api/v1/maps/heatmap?x=1&y=2&z=3&albumId=albumClient1:albumObject1')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      points: [
        {
          count: 5,
          latitude: 37.7749,
          longitude: -122.4194,
          sampledMediaItemId: 'mediaClient1:media1'
        }
      ]
    });
  });

  it('returns 200 when albumId is "root"', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    mockHeatmapGenerator.getHeatmapForTile.mockResolvedValue({ points: [] });
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const res = await request(app)
      .get('/api/v1/maps/heatmap?x=1&y=2&z=3&albumId=root')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ points: [] });
  });

  it('passes resolved descendant albumIds, date range, and withinLocation to HeatmapGenerator', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const descendantIds: AlbumId[] = [
      { clientId: 'albumClient1', objectId: 'albumObject1' },
      { clientId: 'albumClient2', objectId: 'childObject1' }
    ];
    mockAlbumsRepo.listDescendantAlbumIds.mockResolvedValue(descendantIds);

    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    mockHeatmapGenerator.getHeatmapForTile.mockResolvedValue({ points: [] });
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const res = await request(app)
      .get(
        '/api/v1/maps/heatmap?x=1&y=2&z=3&albumId=albumClient1:albumObject1&includeSubAlbums=true&earliest=2025-01-01T00:00:00Z&latest=2025-12-31T23:59:59Z&latitude=37.7749&longitude=-122.4194&range=5000'
      )
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(mockAlbumsRepo.listDescendantAlbumIds).toHaveBeenCalledWith(
      { clientId: 'albumClient1', objectId: 'albumObject1' },
      { abortController: expect.any(AbortController) }
    );
    expect(mockHeatmapGenerator.getHeatmapForTile).toHaveBeenCalledWith(
      { x: 1, y: 2, z: 3 },
      {
        albumId: undefined,
        albumIds: descendantIds,
        earliestDateTaken: new Date('2025-01-01T00:00:00Z'),
        latestDateTaken: new Date('2025-12-31T23:59:59Z'),
        withinLocation: {
          latitude: 37.7749,
          longitude: -122.4194,
          range: 5000
        }
      },
      { abortController: expect.any(AbortController) }
    );
  });

  it('omits album filter when albumId=root and includeSubAlbums=true', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    mockHeatmapGenerator.getHeatmapForTile.mockResolvedValue({ points: [] });
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const res = await request(app)
      .get(
        '/api/v1/maps/heatmap?x=1&y=2&z=3&albumId=root&includeSubAlbums=true'
      )
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(mockAlbumsRepo.listDescendantAlbumIds).not.toHaveBeenCalled();
    expect(mockHeatmapGenerator.getHeatmapForTile).toHaveBeenCalledWith(
      { x: 1, y: 2, z: 3 },
      undefined,
      { abortController: expect.any(AbortController) }
    );
  });

  it('returns 400 if tile parameters are missing or invalid', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const res = await request(app)
      .get('/api/v1/maps/heatmap?x=notANumber&y=2&z=3')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: 'Invalid request'
    });
  });

  it('returns 400 if albumId or geo params are invalid', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const invalidAlbumRes = await request(app)
      .get('/api/v1/maps/heatmap?x=1&y=2&z=3&albumId=invalid')
      .set('Authorization', `Bearer ${token}`);
    expect(invalidAlbumRes.statusCode).toBe(400);

    const partialGeoRes = await request(app)
      .get('/api/v1/maps/heatmap?x=1&y=2&z=3&latitude=37.77')
      .set('Authorization', `Bearer ${token}`);
    expect(partialGeoRes.statusCode).toBe(400);
  });

  it('returns 200 with empty points array if no heatmap data', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    mockHeatmapGenerator.getHeatmapForTile.mockResolvedValue({ points: [] });
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const res = await request(app)
      .get('/api/v1/maps/heatmap?x=1&y=2&z=3')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ points: [] });
  });

  it('returns 500 on unexpected error', async () => {
    const mockAlbumsRepo = mock<AlbumsStore>();
    const mockHeatmapGenerator = mock<HeatmapGenerator>();
    mockHeatmapGenerator.getHeatmapForTile.mockRejectedValue(
      new Error('Unexpected failure')
    );
    const app = express();
    app.use(
      await getHeatmapPoints(
        MOCK_ROOT_ALBUM_ID,
        mockAlbumsRepo,
        mockHeatmapGenerator
      )
    );

    const res = await request(app)
      .get('/api/v1/maps/heatmap?x=1&y=2&z=3')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(500);
  });
});
