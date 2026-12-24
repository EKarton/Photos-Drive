import express from 'express';
import { mock } from 'jest-mock-extended';
import request from 'supertest';
import searchMediaItemsRouter from '../../../src/routes/media_items/search_media_items';
import { AlbumId } from '../../../src/services/core/albums/Albums';
import { AlbumsStore } from '../../../src/services/core/albums/BaseAlbumsStore';
import {
  MediaItemsStore,
  SortByDirection,
  SortByField
} from '../../../src/services/core/media_items/BaseMediaItemsStore';
import { MediaItem } from '../../../src/services/core/media_items/MediaItems';
import { fakeAuthEnv, generateTestToken } from '../utils/auth';
import { setupTestEnv } from '../utils/env';

const MOCK_ROOT_ALBUM_ID: AlbumId = {
  clientId: 'albumClient1',
  objectId: 'rootAlbumObject'
};

const MOCK_MEDIA_ITEMS: MediaItem[] = [
  {
    id: {
      clientId: 'albumClient1',
      objectId: 'mediaItem1'
    },
    file_name: 'dog.png',
    location: {
      latitude: 123,
      longitude: 456
    },
    gphotos_client_id: 'gPhotosClient1',
    gphotos_media_item_id: 'gPhotosMediaItem1',
    album_id: {
      clientId: 'albumClient1',
      objectId: 'albumObject1'
    },
    width: 1000,
    height: 2000,
    date_taken: new Date('2025-06-07T17:00:00.000Z'),
    mime_type: 'image/png'
  },
  {
    id: {
      clientId: 'albumClient1',
      objectId: 'mediaItem2'
    },
    file_name: 'cat.png',
    location: {
      latitude: 123,
      longitude: 456
    },
    gphotos_client_id: 'gPhotosClient1',
    gphotos_media_item_id: 'gPhotosMediaItem1',
    album_id: {
      clientId: 'albumClient1',
      objectId: 'albumObject1'
    },
    width: 100,
    height: 200,
    date_taken: new Date('2024-06-07T17:00:00.000Z'),
    mime_type: 'image/png'
  }
];

describe('GET api/v1/media-items/search', () => {
  let cleanupTestEnvFn = () => {};
  let token = '';

  beforeEach(async () => {
    jest.resetModules();
    cleanupTestEnvFn = setupTestEnv({
      ...fakeAuthEnv
    });
    token = await generateTestToken();
  });

  afterEach(() => {
    cleanupTestEnvFn();
  });

  it('should return 200 with default params when query params are missing', async () => {
    const albumsRepo = mock<AlbumsStore>();
    const repo = mock<MediaItemsStore>();
    repo.listMediaItems.mockResolvedValue({
      mediaItems: MOCK_MEDIA_ITEMS,
      nextPageToken: undefined
    });
    const app = express();
    app.use(await searchMediaItemsRouter(MOCK_ROOT_ALBUM_ID, albumsRepo, repo));

    const res = await request(app)
      .get('/api/v1/media-items/search')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      mediaItems: [
        {
          id: 'albumClient1:mediaItem1',
          albumId: 'albumClient1:albumObject1',
          fileName: 'dog.png',
          gPhotosMediaItemId: 'gPhotosClient1:gPhotosMediaItem1',
          location: {
            latitude: 123,
            longitude: 456
          },
          width: 1000,
          height: 2000,
          dateTaken: '2025-06-07T17:00:00.000Z',
          mimeType: 'image/png'
        },
        {
          id: 'albumClient1:mediaItem2',
          albumId: 'albumClient1:albumObject1',
          fileName: 'cat.png',
          gPhotosMediaItemId: 'gPhotosClient1:gPhotosMediaItem1',
          location: {
            latitude: 123,
            longitude: 456
          },
          width: 100,
          height: 200,
          dateTaken: '2024-06-07T17:00:00.000Z',
          mimeType: 'image/png'
        }
      ],
      nextPageToken: undefined
    });
    expect(repo.listMediaItems).toHaveBeenCalledWith(
      {
        albumId: undefined,
        albumIds: undefined,
        earliestDateTaken: undefined,
        latestDateTaken: undefined,
        withinLocation: undefined,
        pageSize: 25,
        pageToken: undefined,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      },
      { abortController: expect.any(AbortController) }
    );
  });

  it('should return 200 with query params populated', async () => {
    const albumsRepo = mock<AlbumsStore>();
    const repo = mock<MediaItemsStore>();
    repo.listMediaItems.mockResolvedValue({
      mediaItems: [],
      nextPageToken: 'next-token'
    });

    const app = express();
    app.use(await searchMediaItemsRouter(MOCK_ROOT_ALBUM_ID, albumsRepo, repo));

    const res = await request(app)
      .get(
        '/api/v1/media-items/search?albumId=albumClient1:albumObject1&pageSize=10&pageToken=abc&sortBy=id&sortDir=asc&earliest=2025-01-01T00:00:00Z&latest=2025-04-01T00:00:00Z&latitude=-48&longitude=95&range=300'
      )
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      mediaItems: [],
      nextPageToken: 'next-token'
    });
    expect(repo.listMediaItems).toHaveBeenCalledWith(
      {
        albumId: {
          clientId: 'albumClient1',
          objectId: 'albumObject1'
        },
        albumIds: undefined,
        earliestDateTaken: new Date('2025-01-01T00:00:00Z'),
        latestDateTaken: new Date('2025-04-01T00:00:00Z'),
        withinLocation: {
          latitude: -48,
          longitude: 95,
          range: 300
        },
        pageSize: 10,
        pageToken: 'abc',
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      },
      { abortController: expect.any(AbortController) }
    );
  });

  it('should resolve descendant albumIds when includeSubAlbums=true for a non-root album', async () => {
    const albumsRepo = mock<AlbumsStore>();
    const descendantIds: AlbumId[] = [
      { clientId: 'albumClient1', objectId: 'albumObject1' },
      { clientId: 'albumClient2', objectId: 'childObject1' }
    ];
    albumsRepo.listDescendantAlbumIds.mockResolvedValue(descendantIds);

    const repo = mock<MediaItemsStore>();
    repo.listMediaItems.mockResolvedValue({ mediaItems: [] });

    const app = express();
    app.use(await searchMediaItemsRouter(MOCK_ROOT_ALBUM_ID, albumsRepo, repo));

    const res = await request(app)
      .get(
        '/api/v1/media-items/search?albumId=albumClient1:albumObject1&includeSubAlbums=true'
      )
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(albumsRepo.listDescendantAlbumIds).toHaveBeenCalledWith(
      { clientId: 'albumClient1', objectId: 'albumObject1' },
      { abortController: expect.any(AbortController) }
    );
    expect(repo.listMediaItems).toHaveBeenCalledWith(
      expect.objectContaining({
        albumId: undefined,
        albumIds: descendantIds
      }),
      { abortController: expect.any(AbortController) }
    );
  });

  it('should skip album filtering when albumId=root and includeSubAlbums=true', async () => {
    const albumsRepo = mock<AlbumsStore>();
    const repo = mock<MediaItemsStore>();
    repo.listMediaItems.mockResolvedValue({ mediaItems: [] });

    const app = express();
    app.use(await searchMediaItemsRouter(MOCK_ROOT_ALBUM_ID, albumsRepo, repo));

    const res = await request(app)
      .get('/api/v1/media-items/search?albumId=root&includeSubAlbums=true')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(200);
    expect(albumsRepo.listDescendantAlbumIds).not.toHaveBeenCalled();
    expect(repo.listMediaItems).toHaveBeenCalledWith(
      expect.objectContaining({
        albumId: undefined,
        albumIds: undefined
      }),
      { abortController: expect.any(AbortController) }
    );
  });

  it('should return 400 when request is not valid', async () => {
    const albumsRepo = mock<AlbumsStore>();
    const repo = mock<MediaItemsStore>();
    const app = express();
    app.use(await searchMediaItemsRouter(MOCK_ROOT_ALBUM_ID, albumsRepo, repo));

    const res = await request(app)
      .get('/api/v1/media-items/search?pageSize=1000')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid request' });
  });

  it('should return 400 when partial geolocation params or invalid coordinates are provided', async () => {
    const albumsRepo = mock<AlbumsStore>();
    const repo = mock<MediaItemsStore>();
    const app = express();
    app.use(await searchMediaItemsRouter(MOCK_ROOT_ALBUM_ID, albumsRepo, repo));

    const partialRes = await request(app)
      .get('/api/v1/media-items/search?latitude=37.77&longitude=-122.41')
      .set('Authorization', `Bearer ${token}`);
    expect(partialRes.statusCode).toBe(400);

    const outOfRangeRes = await request(app)
      .get(
        '/api/v1/media-items/search?latitude=95&longitude=-122.41&range=1000'
      )
      .set('Authorization', `Bearer ${token}`);
    expect(outOfRangeRes.statusCode).toBe(400);

    const negativeRangeRes = await request(app)
      .get(
        '/api/v1/media-items/search?latitude=37.77&longitude=-122.41&range=0'
      )
      .set('Authorization', `Bearer ${token}`);
    expect(negativeRangeRes.statusCode).toBe(400);
  });

  it('should return 500 when an unexpected error is thrown', async () => {
    const albumsRepo = mock<AlbumsStore>();
    const repo = mock<MediaItemsStore>();
    repo.listMediaItems.mockRejectedValue(new Error('Something went wrong'));
    const app = express();
    app.use(await searchMediaItemsRouter(MOCK_ROOT_ALBUM_ID, albumsRepo, repo));

    const res = await request(app)
      .get('/api/v1/media-items/search')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toBe(500);
  });
});
