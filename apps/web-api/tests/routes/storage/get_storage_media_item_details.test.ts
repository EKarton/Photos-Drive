import { AxiosError, AxiosResponse } from 'axios';
import express from 'express';
import { mock } from 'jest-mock-extended';
import request from 'supertest';
import getStorageMediaItemDetails from '../../../src/routes/storage/get_storage_media_item_details';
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

describe('GET /api/v1/storage/media-items/:storageMediaItemId', () => {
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

  it('returns 200 normalized details for Cloudinary image and video', async () => {
    const gPhotosRepo = mock<GPhotosClientsRepository>();
    const cldRepo = new CloudinaryClientsRepository();
    cldRepo.addCloudinaryClient(
      'cld1',
      new CloudinaryClient('Cloud 1', 'demo_cloud', 'k1', 's1')
    );

    const app = express();
    app.use(await getStorageMediaItemDetails(gPhotosRepo, cldRepo));

    const imgRes = await request(app)
      .get('/api/v1/storage/media-items/cld1:image:pd_abc')
      .set('Authorization', `Bearer ${token}`);
    expect(imgRes.statusCode).toEqual(200);
    expect(imgRes.body.mimeType).toEqual('image/jpeg');
    expect(imgRes.body.thumbnailUrl).toContain('res.cloudinary.com/demo_cloud');
    expect(imgRes.body.fullUrl).toContain('/f_auto,q_auto/pd_abc.jpg');
    expect(imgRes.body.downloadUrl).toContain('/fl_attachment/pd_abc.jpg');

    const vidRes = await request(app)
      .get('/api/v1/storage/media-items/cld1:video:pd_vid')
      .set('Authorization', `Bearer ${token}`);
    expect(vidRes.statusCode).toEqual(200);
    expect(vidRes.body.mimeType).toEqual('video/mp4');
    expect(vidRes.body.thumbnailUrl).toContain('so_auto');
    expect(vidRes.body.fullUrl).toContain('/f_mp4,q_auto/pd_vid.mp4');
  });

  it('returns 200 normalized details for GPhotos image and video', async () => {
    const gClient = mock<GPhotosClient>();
    gClient.getMediaItem.mockResolvedValueOnce({
      id: 'gp1',
      productUrl: 'https://photos.google.com/1',
      baseUrl: 'https://lh3.googleusercontent.com/abc',
      mimeType: 'image/jpeg',
      mediaMetadata: { width: '1920', height: '1080' },
      filename: 'pic.jpg'
    });
    gClient.getMediaItem.mockResolvedValueOnce({
      id: 'gp2',
      productUrl: 'https://photos.google.com/2',
      baseUrl: 'https://lh3.googleusercontent.com/def',
      mimeType: 'video/mp4',
      mediaMetadata: {},
      filename: 'vid.mp4'
    });
    gClient.getMediaItem.mockResolvedValueOnce({
      id: 'gp3',
      productUrl: 'https://photos.google.com/3',
      baseUrl: 'https://lh3.googleusercontent.com/ghi',
      mimeType: 'image/png',
      mediaMetadata: {},
      filename: 'nodims.png'
    });

    const gPhotosRepo = mock<GPhotosClientsRepository>();
    gPhotosRepo.getGPhotosClientById.mockReturnValue(gClient);
    const cldRepo = new CloudinaryClientsRepository();

    const app = express();
    app.use(await getStorageMediaItemDetails(gPhotosRepo, cldRepo));

    const imgRes = await request(app)
      .get('/api/v1/storage/media-items/gpClient1:gp1')
      .set('Authorization', `Bearer ${token}`);
    expect(imgRes.statusCode).toEqual(200);
    expect(imgRes.body).toEqual({
      thumbnailUrl: 'https://lh3.googleusercontent.com/abc',
      fullUrl: 'https://lh3.googleusercontent.com/abc=w1920-h1080',
      downloadUrl: 'https://lh3.googleusercontent.com/abc=d',
      mimeType: 'image/jpeg',
      width: 1920,
      height: 1080
    });

    const vidRes = await request(app)
      .get('/api/v1/storage/media-items/gpClient1:gp2')
      .set('Authorization', `Bearer ${token}`);
    expect(vidRes.statusCode).toEqual(200);
    expect(vidRes.body).toEqual({
      thumbnailUrl: 'https://lh3.googleusercontent.com/def',
      fullUrl: 'https://lh3.googleusercontent.com/def=dv',
      downloadUrl: 'https://lh3.googleusercontent.com/def=dv',
      mimeType: 'video/mp4'
    });

    const noDimsRes = await request(app)
      .get('/api/v1/storage/media-items/gpClient1:gp3')
      .set('Authorization', `Bearer ${token}`);
    expect(noDimsRes.statusCode).toEqual(200);
    expect(noDimsRes.body.fullUrl).toEqual(
      'https://lh3.googleusercontent.com/ghi'
    );
  });

  it('returns 400 on invalid storage media item ID format', async () => {
    const app = express();
    app.use(
      await getStorageMediaItemDetails(
        mock<GPhotosClientsRepository>(),
        new CloudinaryClientsRepository()
      )
    );

    const res = await request(app)
      .get('/api/v1/storage/media-items/badid')
      .set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toEqual(400);
  });

  it('returns 404 when storage client or baseUrl is missing', async () => {
    const gClient = mock<GPhotosClient>();
    gClient.getMediaItem.mockResolvedValue({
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
        throw new NoGPhotosClientFoundError('missing');
      });

    const app = express();
    app.use(
      await getStorageMediaItemDetails(
        gPhotosRepo,
        new CloudinaryClientsRepository()
      )
    );

    const noBaseUrl = await request(app)
      .get('/api/v1/storage/media-items/gp1:item1')
      .set('Authorization', `Bearer ${token}`);
    expect(noBaseUrl.statusCode).toEqual(404);

    const missingClient = await request(app)
      .get('/api/v1/storage/media-items/missing:item1')
      .set('Authorization', `Bearer ${token}`);
    expect(missingClient.statusCode).toEqual(404);
  });

  it('maps auth, refresh, axios, and unexpected errors properly', async () => {
    const gClient = mock<GPhotosClient>();
    gClient.getMediaItem
      .mockRejectedValueOnce(new ReauthRequiredError('gp1'))
      .mockRejectedValueOnce(new TokenRefreshTimeoutError('gp1'))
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
    app.use(
      await getStorageMediaItemDetails(
        gPhotosRepo,
        new CloudinaryClientsRepository()
      )
    );

    expect(
      (
        await request(app)
          .get('/api/v1/storage/media-items/gp1:item1')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(503);

    expect(
      (
        await request(app)
          .get('/api/v1/storage/media-items/gp1:item1')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(503);

    expect(
      (
        await request(app)
          .get('/api/v1/storage/media-items/gp1:item1')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(502);

    expect(
      (
        await request(app)
          .get('/api/v1/storage/media-items/gp1:item1')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(429);

    expect(
      (
        await request(app)
          .get('/api/v1/storage/media-items/gp1:item1')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(500);

    expect(
      (
        await request(app)
          .get('/api/v1/storage/media-items/gp1:item1')
          .set('Authorization', `Bearer ${token}`)
      ).statusCode
    ).toEqual(500);
  });
});
