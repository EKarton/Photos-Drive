import { AxiosError, AxiosResponse } from 'axios';
import express from 'express';
import { mock } from 'jest-mock-extended';
import request from 'supertest';
import getMediaItemUrls from '../../../src/routes/media_items/get_media_item_urls';
import { MongoDbClientNotFoundError } from '../../../src/services/core/databases/MongoDbClientsStore';
import {
  MediaItemNotFoundError,
  MediaItemsStore
} from '../../../src/services/core/media_items/BaseMediaItemsStore';
import { MediaItem } from '../../../src/services/core/media_items/MediaItems';
import { CloudinaryClient } from '../../../src/services/core/storage/cloudinary/CloudinaryClient';
import { CloudinaryClientsRepository } from '../../../src/services/core/storage/cloudinary/CloudinaryClientsRepository';
import { GPhotosClient } from '../../../src/services/core/storage/gphotos/GPhotosClient';
import {
  GPhotosClientsRepository,
  NoGPhotosClientFoundError
} from '../../../src/services/core/storage/gphotos/GPhotosClientsRepository';
import {
  ReauthRequiredError,
  TokenRefreshTimeoutError
} from '../../../src/services/core/storage/gphotos/TokenRefreshCoordinator';
import { fakeAuthEnv, generateTestToken } from '../utils/auth';
import { setupTestEnv } from '../utils/env';

const baseMediaItem: MediaItem = {
  id: { clientId: 'db1', objectId: 'item1' },
  file_name: 'pic.jpg',
  gphotos_client_id: 'gpClient1',
  gphotos_media_item_id: 'gp1',
  album_id: { clientId: 'db1', objectId: 'album1' },
  width: 1920,
  height: 1080,
  date_taken: new Date('2025-01-01T00:00:00.000Z'),
  mime_type: 'image/jpeg'
};

describe('GET /api/v1/media-items/:id/urls', () => {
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

  it('returns 200 signed Cloudinary URLs for Cloudinary-only items and prefers Google Photos when both exist', async () => {
    const mediaRepo = mock<MediaItemsStore>();
    mediaRepo.getMediaItemById
      .mockResolvedValueOnce({
        ...baseMediaItem,
        gphotos_client_id: undefined,
        gphotos_media_item_id: undefined,
        cloudinary_client_id: 'cld1',
        cloudinary_media_item_id: 'image:pd_abc'
      })
      .mockResolvedValueOnce({
        ...baseMediaItem,
        gphotos_client_id: undefined,
        gphotos_media_item_id: undefined,
        cloudinary_client_id: 'cld1',
        cloudinary_media_item_id: 'video:pd_vid'
      })
      .mockResolvedValueOnce({
        ...baseMediaItem,
        cloudinary_client_id: 'cld1',
        cloudinary_media_item_id: 'image:pd_abc'
      });

    const gClient = mock<GPhotosClient>();
    gClient.getMediaItem.mockResolvedValueOnce({
      id: 'gp1',
      productUrl: 'https://photos.google.com/1',
      baseUrl: 'https://lh3.googleusercontent.com/preferred_gp',
      mimeType: 'image/jpeg',
      mediaMetadata: { width: '1920', height: '1080' },
      filename: 'pic.jpg'
    });
    const gPhotosRepo = mock<GPhotosClientsRepository>();
    gPhotosRepo.getGPhotosClientById.mockReturnValue(gClient);

    const cldRepo = new CloudinaryClientsRepository();
    cldRepo.addCloudinaryClient(
      'cld1',
      new CloudinaryClient('Cloud 1', 'demo_cloud', 'k1', 's1')
    );

    const app = express();
    app.use(await getMediaItemUrls(mediaRepo, gPhotosRepo, cldRepo));

    const imgRes = await request(app)
      .get('/api/v1/media-items/db1:item1/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(imgRes.statusCode).toEqual(200);
    expect(imgRes.body.thumbnailUrl).toContain('res.cloudinary.com/demo_cloud');
    expect(imgRes.body.fullUrl).toContain('/f_auto,q_auto/pd_abc.jpg');
    expect(imgRes.body.downloadUrl).toContain('/fl_attachment/pd_abc.jpg');

    const vidRes = await request(app)
      .get('/api/v1/media-items/db1:item1/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(vidRes.statusCode).toEqual(200);
    expect(vidRes.body.thumbnailUrl).toContain('so_auto');
    expect(vidRes.body.fullUrl).toContain('/f_mp4,q_auto/pd_vid.mp4');
    expect(gPhotosRepo.getGPhotosClientById).not.toHaveBeenCalled();

    const bothRes = await request(app)
      .get('/api/v1/media-items/db1:item1/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(bothRes.statusCode).toEqual(200);
    expect(bothRes.body).toEqual({
      thumbnailUrl: 'https://lh3.googleusercontent.com/preferred_gp',
      fullUrl: 'https://lh3.googleusercontent.com/preferred_gp=w1920-h1080',
      downloadUrl: 'https://lh3.googleusercontent.com/preferred_gp=d'
    });
    expect(gPhotosRepo.getGPhotosClientById).toHaveBeenCalledWith('gpClient1');
  });

  it('returns 404 when Cloudinary client is missing or item has no storage pointers', async () => {
    const mediaRepo = mock<MediaItemsStore>();
    mediaRepo.getMediaItemById
      .mockResolvedValueOnce({
        ...baseMediaItem,
        gphotos_client_id: undefined,
        gphotos_media_item_id: undefined,
        cloudinary_client_id: 'missing_cld',
        cloudinary_media_item_id: 'image:pd_abc'
      })
      .mockResolvedValueOnce({
        ...baseMediaItem,
        gphotos_client_id: undefined,
        gphotos_media_item_id: undefined
      });

    const app = express();
    app.use(
      await getMediaItemUrls(
        mediaRepo,
        mock<GPhotosClientsRepository>(),
        new CloudinaryClientsRepository()
      )
    );

    expect(
      (
        await request(app)
          .get('/api/v1/media-items/db1:item1/urls')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(404);
    expect(
      (
        await request(app)
          .get('/api/v1/media-items/db1:item1/urls')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(404);
  });

  it('returns 200 URLs for image, video, and legacy media items without dimensions', async () => {
    const mediaRepo = mock<MediaItemsStore>();
    mediaRepo.getMediaItemById
      .mockResolvedValueOnce(baseMediaItem)
      .mockResolvedValueOnce({
        ...baseMediaItem,
        file_name: 'vid.mp4',
        mime_type: 'video/mp4',
        gphotos_media_item_id: 'gp2'
      })
      .mockResolvedValueOnce({
        ...baseMediaItem,
        width: 0,
        height: 0,
        mime_type: 'none',
        gphotos_media_item_id: 'gp3'
      })
      .mockResolvedValueOnce({
        ...baseMediaItem,
        width: 0,
        height: 0,
        mime_type: 'image/png',
        gphotos_media_item_id: 'gp4'
      });

    const gClient = mock<GPhotosClient>();
    gClient.getMediaItem
      .mockResolvedValueOnce({
        id: 'gp1',
        productUrl: 'https://photos.google.com/1',
        baseUrl: 'https://lh3.googleusercontent.com/img1',
        mimeType: 'image/jpeg',
        mediaMetadata: { width: '1920', height: '1080' },
        filename: 'pic.jpg'
      })
      .mockResolvedValueOnce({
        id: 'gp2',
        productUrl: 'https://photos.google.com/2',
        baseUrl: 'https://lh3.googleusercontent.com/vid2',
        mimeType: 'video/mp4',
        mediaMetadata: {},
        filename: 'vid.mp4'
      })
      .mockResolvedValueOnce({
        id: 'gp3',
        productUrl: 'https://photos.google.com/3',
        baseUrl: 'https://lh3.googleusercontent.com/fallback3',
        mimeType: 'image/jpeg',
        mediaMetadata: { width: '800', height: '600' },
        filename: 'legacy.jpg'
      })
      .mockResolvedValueOnce({
        id: 'gp4',
        productUrl: 'https://photos.google.com/4',
        baseUrl: 'https://lh3.googleusercontent.com/nodims4',
        mimeType: 'image/png',
        mediaMetadata: {},
        filename: 'nodims.png'
      });

    const gPhotosRepo = mock<GPhotosClientsRepository>();
    gPhotosRepo.getGPhotosClientById.mockReturnValue(gClient);

    const app = express();
    app.use(await getMediaItemUrls(mediaRepo, gPhotosRepo));

    const imgRes = await request(app)
      .get('/api/v1/media-items/db1:item1/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(imgRes.statusCode).toEqual(200);
    expect(imgRes.body).toEqual({
      thumbnailUrl: 'https://lh3.googleusercontent.com/img1',
      fullUrl: 'https://lh3.googleusercontent.com/img1=w1920-h1080',
      downloadUrl: 'https://lh3.googleusercontent.com/img1=d'
    });

    const vidRes = await request(app)
      .get('/api/v1/media-items/db1:item1/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(vidRes.statusCode).toEqual(200);
    expect(vidRes.body).toEqual({
      thumbnailUrl: 'https://lh3.googleusercontent.com/vid2',
      fullUrl: 'https://lh3.googleusercontent.com/vid2=dv',
      downloadUrl: 'https://lh3.googleusercontent.com/vid2=dv'
    });

    const fallbackRes = await request(app)
      .get('/api/v1/media-items/db1:item1/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(fallbackRes.statusCode).toEqual(200);
    expect(fallbackRes.body).toEqual({
      thumbnailUrl: 'https://lh3.googleusercontent.com/fallback3',
      fullUrl: 'https://lh3.googleusercontent.com/fallback3=w800-h600',
      downloadUrl: 'https://lh3.googleusercontent.com/fallback3=d'
    });

    const noDimsRes = await request(app)
      .get('/api/v1/media-items/db1:item1/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(noDimsRes.statusCode).toEqual(200);
    expect(noDimsRes.body).toEqual({
      thumbnailUrl: 'https://lh3.googleusercontent.com/nodims4',
      fullUrl: 'https://lh3.googleusercontent.com/nodims4',
      downloadUrl: 'https://lh3.googleusercontent.com/nodims4=d'
    });
  });

  it('returns 400 on invalid media item ID format', async () => {
    const app = express();
    app.use(
      await getMediaItemUrls(
        mock<MediaItemsStore>(),
        mock<GPhotosClientsRepository>()
      )
    );

    const res = await request(app)
      .get('/api/v1/media-items/invalidid/urls')
      .set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toEqual(400);
  });

  it('returns 404 when media item, DB client, storage client, or baseUrl is missing', async () => {
    const mediaRepo = mock<MediaItemsStore>();
    mediaRepo.getMediaItemById
      .mockRejectedValueOnce(new MongoDbClientNotFoundError('db1'))
      .mockRejectedValueOnce(
        new MediaItemNotFoundError({ clientId: 'db1', objectId: 'item1' })
      )
      .mockResolvedValueOnce(baseMediaItem)
      .mockResolvedValueOnce(baseMediaItem);

    const gClient = mock<GPhotosClient>();
    gClient.getMediaItem.mockResolvedValueOnce({
      id: 'gp1',
      productUrl: 'https://photos.google.com/1',
      mimeType: 'image/jpeg',
      mediaMetadata: {},
      filename: 'pic.jpg'
    });

    const gPhotosRepo = mock<GPhotosClientsRepository>();
    gPhotosRepo.getGPhotosClientById
      .mockReturnValueOnce(gClient)
      .mockImplementationOnce(() => {
        throw new NoGPhotosClientFoundError('gpClient1');
      });

    const app = express();
    app.use(await getMediaItemUrls(mediaRepo, gPhotosRepo));

    for (let i = 0; i < 4; i++) {
      const res = await request(app)
        .get('/api/v1/media-items/db1:item1/urls')
        .set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toEqual(404);
    }
  });

  it('maps auth, refresh, axios, and unexpected errors properly', async () => {
    const mediaRepo = mock<MediaItemsStore>();
    mediaRepo.getMediaItemById.mockResolvedValue(baseMediaItem);

    const gClient = mock<GPhotosClient>();
    gClient.getMediaItem
      .mockRejectedValueOnce(new ReauthRequiredError('gpClient1'))
      .mockRejectedValueOnce(new TokenRefreshTimeoutError('gpClient1'))
      .mockRejectedValueOnce(
        new AxiosError('unauth', '401', undefined, undefined, {
          status: 401,
          data: { message: 'unauth' }
        } as AxiosResponse)
      )
      .mockRejectedValueOnce(
        new AxiosError('rate', '429', undefined, undefined, {
          status: 429,
          data: { message: 'rate' }
        } as AxiosResponse)
      )
      .mockRejectedValueOnce(new AxiosError('network'))
      .mockRejectedValueOnce(new Error('boom'));

    const gPhotosRepo = mock<GPhotosClientsRepository>();
    gPhotosRepo.getGPhotosClientById.mockReturnValue(gClient);

    const app = express();
    app.use(await getMediaItemUrls(mediaRepo, gPhotosRepo));

    const expectedStatuses = [503, 503, 502, 429, 500, 500];
    for (const status of expectedStatuses) {
      const res = await request(app)
        .get('/api/v1/media-items/db1:item1/urls')
        .set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toEqual(status);
    }
  });
});
