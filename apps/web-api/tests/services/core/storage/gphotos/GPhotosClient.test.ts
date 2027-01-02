import nock from 'nock';
import { GPhotosConfig } from '../../../../../src/services/core/config/ConfigStore';
import { MediaItem } from '../../../../../src/services/core/storage/gphotos/GMediaItems';
import {
  GPhotosClient,
  GPhotosCredentials
} from '../../../../../src/services/core/storage/gphotos/GPhotosClient';

const sampleMediaItem: MediaItem = {
  id: 'sample-media-item-001',
  description: 'A sample media item representing a beautiful landscape photo.',
  productUrl: 'https://photos.google.com/lr/album/sample-media-item-001',
  baseUrl: 'https://lh3.googleusercontent.com/sample-media-item-001',
  mimeType: 'image/jpeg',
  mediaMetadata: {
    creationTime: '2021-06-15T12:34:56Z',
    width: '1920',
    height: '1080'
  },
  filename: 'beautiful-landscape.jpg'
};

describe('GPhotosClient', () => {
  const credentials: GPhotosCredentials = {
    token: 'initial_access_token',
    tokenUri: 'https://oauth2.googleapis.com/token',
    refreshToken: 'valid_refresh_token',
    clientId: 'test_client_id',
    clientSecret: 'test_client_secret'
  };

  function createClient(
    initialCreds: GPhotosCredentials = credentials,
    extraOptions: {
      tokenVersion?: number;
      proactiveRefreshMarginMs?: number;
      coordinatedRefresh?: (
        failedVersion: number,
        doOAuthRefresh: (
          currentCredentials: GPhotosCredentials
        ) => Promise<GPhotosCredentials>
      ) => Promise<GPhotosConfig>;
    } = {}
  ): GPhotosClient {
    let storedCreds = initialCreds;
    let storedVersion = extraOptions.tokenVersion ?? 0;

    return new GPhotosClient('Test Account', initialCreds, {
      tokenVersion: storedVersion,
      proactiveRefreshMarginMs: extraOptions.proactiveRefreshMarginMs,
      coordinatedRefresh:
        extraOptions.coordinatedRefresh ??
        (async (_failedVersion, doOAuthRefresh) => {
          storedCreds = await doOAuthRefresh(storedCreds);
          storedVersion += 1;
          return {
            id: 'acct-1',
            name: 'Test Account',
            credentials: storedCreds,
            tokenVersion: storedVersion
          };
        })
    });
  }

  afterEach(() => {
    nock.cleanAll();
  });

  afterAll(() => {
    nock.cleanAll();
    nock.restore();
  });

  describe('getCredentials', () => {
    it('should return the credentials', () => {
      const gphotosClient = createClient();

      expect(gphotosClient.getCredentials()).toEqual(credentials);
    });
  });

  describe('refreshCredentials', () => {
    it('should refresh the access token via coordinator', async () => {
      const newAccessToken = 'new_access_token';

      nock('https://oauth2.googleapis.com')
        .post('/token')
        .reply(200, { access_token: newAccessToken });

      const gphotosClient = createClient();
      await gphotosClient.refreshCredentials();

      expect(gphotosClient.getCredentials().token).toBe(newAccessToken);
    });

    it('should capture rotated refresh_token and numeric or string expires_in on refresh', async () => {
      nock('https://oauth2.googleapis.com').post('/token').reply(200, {
        access_token: 'new_at',
        refresh_token: 'rotated_rt',
        expires_in: 3600
      });

      const gphotosClient = createClient();
      await gphotosClient.refreshCredentials();

      expect(gphotosClient.getCredentials().token).toBe('new_at');
      expect(gphotosClient.getCredentials().refreshToken).toBe('rotated_rt');
      expect(gphotosClient.getCredentials().expiresAt).toBeInstanceOf(Date);

      nock('https://oauth2.googleapis.com').post('/token').reply(200, {
        access_token: 'new_at_2',
        expires_in: '1800'
      });

      await gphotosClient.refreshCredentials();
      expect(gphotosClient.getCredentials().token).toBe('new_at_2');
      expect(gphotosClient.getCredentials().refreshToken).toBe('rotated_rt');
      expect(gphotosClient.getCredentials().expiresAt).toBeInstanceOf(Date);
    });

    it('should ignore stale credentials returned by coordinator with a lower tokenVersion', async () => {
      const gphotosClient = createClient(credentials, {
        tokenVersion: 2,
        coordinatedRefresh: async () => ({
          id: 'acct-1',
          name: 'Test Account',
          credentials: { ...credentials, token: 'stale_token' },
          tokenVersion: 1
        })
      });

      await gphotosClient.refreshCredentials();

      expect(gphotosClient.getCredentials().token).toBe('initial_access_token');
    });

    it('should adopt credentials when coordinator omits tokenVersion', async () => {
      const gphotosClient = createClient(credentials, {
        tokenVersion: 1,
        coordinatedRefresh: async () => ({
          id: 'acct-1',
          name: 'Test Account',
          credentials: { ...credentials, token: 'adopted_token' }
        })
      });

      await gphotosClient.refreshCredentials();

      expect(gphotosClient.getCredentials().token).toBe('adopted_token');
    });

    it('should throw an error if refreshing the access token fails', async () => {
      nock('https://oauth2.googleapis.com')
        .post('/token')
        .reply(400, { error: 'invalid_grant' });

      const gphotosClient = createClient();
      await expect(gphotosClient.refreshCredentials()).rejects.toThrow();

      expect(gphotosClient.getCredentials()).toEqual(credentials);
    });
  });

  describe('getMediaItem', () => {
    const mediaItemId = 'media_item_123';
    const mediaItemUrl = `/v1/mediaItems/${mediaItemId}`;

    it('should return media item details when the request is successful', async () => {
      nock('https://photoslibrary.googleapis.com')
        .get(mediaItemUrl)
        .matchHeader('Authorization', `Bearer ${credentials.token}`)
        .reply(200, sampleMediaItem);

      const client = createClient();

      const result = await client.getMediaItem(mediaItemId);

      expect(result).toEqual(sampleMediaItem);
    });

    it('should refresh token and retry when access token is expired (401)', async () => {
      const newAccessToken = 'new_access_token';

      nock('https://photoslibrary.googleapis.com')
        .get(mediaItemUrl)
        .matchHeader('Authorization', `Bearer ${credentials.token}`)
        .reply(401);

      nock('https://oauth2.googleapis.com')
        .post('/token')
        .reply(200, { access_token: newAccessToken });

      nock('https://photoslibrary.googleapis.com')
        .get(mediaItemUrl)
        .matchHeader('Authorization', `Bearer ${newAccessToken}`)
        .reply(200, sampleMediaItem);

      const client = createClient();

      const result = await client.getMediaItem(mediaItemId);

      expect(result).toEqual(sampleMediaItem);
      expect(client.getCredentials().token).toBe(newAccessToken);
    });

    it('should URL-encode special characters in mediaItemId', async () => {
      const unsafeId = '../albums/secret';
      nock('https://photoslibrary.googleapis.com')
        .get(`/v1/mediaItems/${encodeURIComponent(unsafeId)}`)
        .matchHeader('Authorization', `Bearer ${credentials.token}`)
        .reply(200, sampleMediaItem);

      const client = createClient();

      const result = await client.getMediaItem(unsafeId);

      expect(result).toEqual(sampleMediaItem);
    });

    it('should proactively refresh before getMediaItem when expiresAt is within margin', async () => {
      nock('https://oauth2.googleapis.com')
        .post('/token')
        .reply(200, { access_token: 'proactive_at', expires_in: 3600 });

      nock('https://photoslibrary.googleapis.com')
        .get(mediaItemUrl)
        .matchHeader('Authorization', 'Bearer proactive_at')
        .reply(200, sampleMediaItem);

      const client = createClient(
        {
          ...credentials,
          expiresAt: new Date(Date.now() + 60_000)
        },
        { proactiveRefreshMarginMs: 300_000 }
      );

      const result = await client.getMediaItem(mediaItemId);

      expect(result).toEqual(sampleMediaItem);
      expect(client.getCredentials().token).toBe('proactive_at');
    });

    it('should throw an error if a non-401 error occurs', async () => {
      nock('https://photoslibrary.googleapis.com')
        .get(mediaItemUrl)
        .matchHeader('Authorization', `Bearer ${credentials.token}`)
        .reply(500, { error: 'Internal Server Error' });

      const client = createClient();

      await expect(client.getMediaItem(mediaItemId)).rejects.toThrow();
    });
  });
});
