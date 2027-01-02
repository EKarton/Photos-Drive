import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import express from 'express';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import nock from 'nock';
import request from 'supertest';
import getMediaItemUrls from '../../src/routes/media_items/get_media_item_urls';
import {
  ConfigStoreFromMongoDb,
  DatabaseCollections,
  DatabaseName
} from '../../src/services/core/config/ConfigStoreFromMongoDb';
import { DistributedLockFromMongoDb } from '../../src/services/core/locks/DistributedLockFromMongoDb';
import { DistributedMediaItemsStore } from '../../src/services/core/media_items/DistributedMediaItemsStore';
import { MongoDbMediaItemsStore } from '../../src/services/core/media_items/MongoDbMediaItemsStore';
import { GPhotosClientsRepository } from '../../src/services/core/storage/gphotos/GPhotosClientsRepository';
import { TokenRefreshCoordinatorOptions } from '../../src/services/core/storage/gphotos/TokenRefreshCoordinator';
import { fakeAuthEnv, generateTestToken } from '../routes/utils/auth';
import { setupTestEnv } from '../routes/utils/env';

interface WebApiReplica {
  server: Server;
  port: number;
  mongoClient: MongoClient;
  configStore: ConfigStoreFromMongoDb;
  lockStore: DistributedLockFromMongoDb;
  gPhotosRepo: GPhotosClientsRepository;
  close: () => Promise<void>;
}

interface StrictRotatingOAuthServer {
  tokenUri: string;
  getRefreshCalls: () => number;
  close: () => Promise<void>;
}

const SHARD_CLIENT_ID = 'shard1';

const SAMPLE_MEDIA_ITEM = {
  id: 'photo-123',
  description: 'Multi-replica E2E photo',
  productUrl: 'https://photos.google.com/lr/album/photo-123',
  baseUrl: 'https://lh3.googleusercontent.com/multi-replica-photo-123',
  mimeType: 'image/jpeg',
  mediaMetadata: {
    creationTime: '2026-01-01T00:00:00Z',
    width: '1920',
    height: '1080'
  },
  filename: 'photo-123.jpg'
};

const EXPECTED_URLS_BODY = {
  thumbnailUrl: SAMPLE_MEDIA_ITEM.baseUrl,
  fullUrl: `${SAMPLE_MEDIA_ITEM.baseUrl}=w1920-h1080`,
  downloadUrl: `${SAMPLE_MEDIA_ITEM.baseUrl}=d`
};

describe('Multi-Replica Web API Token Refresh E2E', () => {
  let mongoServer: MongoMemoryServer;
  let adminClient: MongoClient;
  let cleanupTestEnvFn = () => {};
  let authJwt = '';
  const activeReplicas: WebApiReplica[] = [];
  const activeOAuthServers: StrictRotatingOAuthServer[] = [];

  const coordinatorOptions: TokenRefreshCoordinatorOptions = {
    waitPollInitialMs: 15,
    waitPollMaxMs: 30,
    maxWaitMs: 5000
  };

  async function createStrictRotatingOAuthServer(
    initialRefreshToken: string,
    delayMs = 80
  ): Promise<StrictRotatingOAuthServer> {
    let activeRefreshToken = initialRefreshToken;
    let refreshCalls = 0;

    const server = createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/token') {
        res.writeHead(404);
        res.end();
        return;
      }

      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf-8');
        setTimeout(() => {
          refreshCalls += 1;
          const params = new URLSearchParams(body);
          const suppliedRt = params.get('refresh_token');

          if (suppliedRt !== activeRefreshToken) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: 'invalid_grant',
                error_description: `Refresh token already rotated or revoked (${suppliedRt})`
              })
            );
            return;
          }

          const nextAt = `refreshed_at_v${refreshCalls}`;
          const nextRt = `refreshed_rt_v${refreshCalls}`;
          activeRefreshToken = nextRt;

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: nextAt,
              refresh_token: nextRt,
              expires_in: 3600,
              token_type: 'Bearer'
            })
          );
        }, delayMs);
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const { port } = server.address() as AddressInfo;

    const handle: StrictRotatingOAuthServer = {
      tokenUri: `http://127.0.0.1:${port}/token`,
      getRefreshCalls: () => refreshCalls,
      close: async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
      }
    };
    activeOAuthServers.push(handle);
    return handle;
  }

  async function createWebApiReplica(mongoUri: string): Promise<WebApiReplica> {
    const mongoClient = await MongoClient.connect(mongoUri);
    const configStore = new ConfigStoreFromMongoDb(mongoClient);
    const lockStore = new DistributedLockFromMongoDb(mongoClient);
    const gPhotosRepo = await GPhotosClientsRepository.buildFromVault(
      configStore,
      lockStore,
      coordinatorOptions
    );
    const mediaItemsStore = new DistributedMediaItemsStore([
      new MongoDbMediaItemsStore(SHARD_CLIENT_ID, mongoClient)
    ]);

    const app = express();
    app.use(await getMediaItemUrls(mediaItemsStore, gPhotosRepo));

    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const { port } = server.address() as AddressInfo;

    const replica: WebApiReplica = {
      server,
      port,
      mongoClient,
      configStore,
      lockStore,
      gPhotosRepo,
      close: async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        });
        await mongoClient.close(true);
      }
    };
    activeReplicas.push(replica);
    return replica;
  }

  async function seedGPhotosAccount(options: {
    token: string;
    refreshToken: string;
    tokenUri: string;
    expiresAt?: Date;
    tokenVersion?: number;
  }): Promise<string> {
    const id = new ObjectId();
    const doc: Record<string, unknown> = {
      _id: id,
      name: 'replica-e2e@gmail.com',
      read_write_credentials: {
        token: options.token,
        refresh_token: options.refreshToken,
        token_uri: options.tokenUri,
        client_id: 'e2e-client-id',
        client_secret: 'e2e-client-secret',
        ...(options.expiresAt ? { expires_at: options.expiresAt } : {})
      }
    };
    if (options.tokenVersion !== undefined) {
      doc['token_version'] = options.tokenVersion;
    }

    await adminClient
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .insertOne(doc);
    return id.toString();
  }

  async function seedMediaItem(
    gPhotosClientId: string,
    gPhotosMediaItemId: string
  ): Promise<string> {
    const id = new ObjectId();
    await adminClient
      .db(DatabaseName)
      .collection('media_items')
      .insertOne({
        _id: id,
        file_name: SAMPLE_MEDIA_ITEM.filename,
        gphotos_client_id: gPhotosClientId,
        gphotos_media_item_id: gPhotosMediaItemId,
        album_id: `${SHARD_CLIENT_ID}:album1`,
        width: 1920,
        height: 1080,
        date_taken: new Date('2026-01-01T00:00:00Z'),
        mime_type: SAMPLE_MEDIA_ITEM.mimeType
      });
    return `${SHARD_CLIENT_ID}:${id.toString()}`;
  }

  beforeAll(async () => {
    if (!nock.isActive()) {
      nock.activate();
    }
    mongoServer = await MongoMemoryServer.create();
    adminClient = await MongoClient.connect(mongoServer.getUri());
  }, 30000);

  afterAll(async () => {
    nock.cleanAll();
    nock.restore();
    if (adminClient) {
      await adminClient.close(true);
    }
    if (mongoServer) {
      await mongoServer.stop({ force: true });
    }
  }, 30000);

  beforeEach(async () => {
    nock.cleanAll();
    cleanupTestEnvFn = setupTestEnv({
      ...fakeAuthEnv
    });
    authJwt = await generateTestToken();

    const db = adminClient.db(DatabaseName);
    await db.collection(DatabaseCollections.GPHOTOS_CONFIGS).deleteMany({});
    await db.collection(DatabaseCollections.DISTRIBUTED_LOCKS).deleteMany({});
    await db.collection('media_items').deleteMany({});
  });

  afterEach(async () => {
    while (activeReplicas.length > 0) {
      const replica = activeReplicas.pop();
      if (replica) {
        await replica.close();
      }
    }
    while (activeOAuthServers.length > 0) {
      const oauthServer = activeOAuthServers.pop();
      if (oauthServer) {
        await oauthServer.close();
      }
    }
    nock.cleanAll();
    cleanupTestEnvFn();
  });

  it('performs only one refresh and converges both replicas to the exact same token when two concurrent requests hit an expiring token proactively', async () => {
    const oauth = await createStrictRotatingOAuthServer('rt_v0');
    const accountId = await seedGPhotosAccount({
      token: 'expiring_at_v0',
      refreshToken: 'rt_v0',
      tokenUri: oauth.tokenUri,
      // Expiring in 30s (inside GPhotosClient's 5-minute proactive refresh margin).
      expiresAt: new Date(Date.now() + 30_000),
      tokenVersion: 0
    });
    const mediaItemId = await seedMediaItem(accountId, 'photo-expiring');

    const mongoUri = mongoServer.getUri();
    const replicaA = await createWebApiReplica(mongoUri);
    const replicaB = await createWebApiReplica(mongoUri);
    expect(replicaA.port).not.toBe(replicaB.port);

    // Both replicas start with the same expiring token in memory.
    expect(
      replicaA.gPhotosRepo.getGPhotosClientById(accountId).getCredentials()
        .token
    ).toBe('expiring_at_v0');
    expect(
      replicaB.gPhotosRepo.getGPhotosClientById(accountId).getCredentials()
        .token
    ).toBe('expiring_at_v0');

    // Google Photos only accepts the newly refreshed access token.
    nock('https://photoslibrary.googleapis.com')
      .persist()
      .get('/v1/mediaItems/photo-expiring')
      .matchHeader('Authorization', 'Bearer refreshed_at_v1')
      .reply(200, SAMPLE_MEDIA_ITEM);

    // Two concurrent HTTP requests hit the two separate Web API replicas.
    const [resA, resB] = await Promise.all([
      request(replicaA.server)
        .get(`/api/v1/media-items/${mediaItemId}/urls`)
        .set('Authorization', `Bearer ${authJwt}`),
      request(replicaB.server)
        .get(`/api/v1/media-items/${mediaItemId}/urls`)
        .set('Authorization', `Bearer ${authJwt}`)
    ]);

    expect(resA.statusCode).toBe(200);
    expect(resB.statusCode).toBe(200);
    expect(resA.body).toEqual(EXPECTED_URLS_BODY);
    expect(resB.body).toEqual(resA.body);

    // Exactly one upstream OAuth refresh occurred across both replicas.
    expect(oauth.getRefreshCalls()).toBe(1);

    // Both replicas hold the exact same refreshed access token, refresh token, and expiry.
    const credsA = replicaA.gPhotosRepo
      .getGPhotosClientById(accountId)
      .getCredentials();
    const credsB = replicaB.gPhotosRepo
      .getGPhotosClientById(accountId)
      .getCredentials();
    expect(credsA.token).toBe('refreshed_at_v1');
    expect(credsB.token).toBe('refreshed_at_v1');
    expect(credsA.refreshToken).toBe('refreshed_rt_v1');
    expect(credsB.refreshToken).toBe('refreshed_rt_v1');
    expect(credsA.expiresAt).toBeInstanceOf(Date);
    expect(credsA.expiresAt?.getTime()).toBe(credsB.expiresAt?.getTime());

    // Shared MongoDB state matches both replicas.
    const persisted =
      await replicaA.configStore.getGPhotosConfigById(accountId);
    expect(persisted.tokenVersion).toBe(1);
    expect(persisted.lastFencingToken).toBeGreaterThanOrEqual(1);
    expect(persisted.authStatus).toBe('ACTIVE');
    expect(persisted.credentials.token).toBe('refreshed_at_v1');
    expect(persisted.credentials.refreshToken).toBe('refreshed_rt_v1');
    expect(persisted.credentials.expiresAt?.getTime()).toBe(
      credsA.expiresAt?.getTime()
    );

    // Follow-up requests to both replicas succeed immediately with zero additional refreshes.
    const [followUpA, followUpB] = await Promise.all([
      request(replicaA.server)
        .get(`/api/v1/media-items/${mediaItemId}/urls`)
        .set('Authorization', `Bearer ${authJwt}`),
      request(replicaB.server)
        .get(`/api/v1/media-items/${mediaItemId}/urls`)
        .set('Authorization', `Bearer ${authJwt}`)
    ]);
    expect(followUpA.statusCode).toBe(200);
    expect(followUpB.statusCode).toBe(200);
    expect(oauth.getRefreshCalls()).toBe(1);
  }, 15000);

  it('performs only one refresh and converges three replicas to the exact same token when concurrent requests receive upstream 401', async () => {
    const oauth = await createStrictRotatingOAuthServer('rt_legacy_v0');
    // Legacy document without expires_at or token_version: upstream 401 triggers refresh.
    const accountId = await seedGPhotosAccount({
      token: 'expired_legacy_at_v0',
      refreshToken: 'rt_legacy_v0',
      tokenUri: oauth.tokenUri
    });
    const mediaItemId = await seedMediaItem(accountId, 'photo-401');

    const mongoUri = mongoServer.getUri();
    const replicaA = await createWebApiReplica(mongoUri);
    const replicaB = await createWebApiReplica(mongoUri);
    const replicaC = await createWebApiReplica(mongoUri);

    // Old token gets 401; refreshed token succeeds with 200.
    nock('https://photoslibrary.googleapis.com')
      .persist()
      .get('/v1/mediaItems/photo-401')
      .matchHeader('Authorization', 'Bearer expired_legacy_at_v0')
      .reply(401, { error: { code: 401, message: 'Invalid Credentials' } });

    nock('https://photoslibrary.googleapis.com')
      .persist()
      .get('/v1/mediaItems/photo-401')
      .matchHeader('Authorization', 'Bearer refreshed_at_v1')
      .reply(200, SAMPLE_MEDIA_ITEM);

    const [resA, resB, resC] = await Promise.all([
      request(replicaA.server)
        .get(`/api/v1/media-items/${mediaItemId}/urls`)
        .set('Authorization', `Bearer ${authJwt}`),
      request(replicaB.server)
        .get(`/api/v1/media-items/${mediaItemId}/urls`)
        .set('Authorization', `Bearer ${authJwt}`),
      request(replicaC.server)
        .get(`/api/v1/media-items/${mediaItemId}/urls`)
        .set('Authorization', `Bearer ${authJwt}`)
    ]);

    expect(resA.statusCode).toBe(200);
    expect(resB.statusCode).toBe(200);
    expect(resC.statusCode).toBe(200);
    expect(resA.body).toEqual(EXPECTED_URLS_BODY);
    expect(resB.body).toEqual(EXPECTED_URLS_BODY);
    expect(resC.body).toEqual(EXPECTED_URLS_BODY);

    // Strictly one OAuth token refresh across all three colliding replicas.
    expect(oauth.getRefreshCalls()).toBe(1);

    const credsA = replicaA.gPhotosRepo
      .getGPhotosClientById(accountId)
      .getCredentials();
    const credsB = replicaB.gPhotosRepo
      .getGPhotosClientById(accountId)
      .getCredentials();
    const credsC = replicaC.gPhotosRepo
      .getGPhotosClientById(accountId)
      .getCredentials();

    expect(credsA.token).toBe('refreshed_at_v1');
    expect(credsB.token).toBe('refreshed_at_v1');
    expect(credsC.token).toBe('refreshed_at_v1');
    expect(credsA.refreshToken).toBe('refreshed_rt_v1');
    expect(credsB.refreshToken).toBe('refreshed_rt_v1');
    expect(credsC.refreshToken).toBe('refreshed_rt_v1');
    expect(credsA.expiresAt?.getTime()).toBe(credsB.expiresAt?.getTime());
    expect(credsB.expiresAt?.getTime()).toBe(credsC.expiresAt?.getTime());

    const persisted =
      await replicaA.configStore.getGPhotosConfigById(accountId);
    expect(persisted.tokenVersion).toBe(1);
    expect(persisted.authStatus).toBe('ACTIVE');
  }, 15000);

  it('converges an idle replica via Versioned Pull with zero extra OAuth calls after another replica refreshes', async () => {
    const oauth = await createStrictRotatingOAuthServer('rt_staggered_v0');
    const accountId = await seedGPhotosAccount({
      token: 'stale_at_v0',
      refreshToken: 'rt_staggered_v0',
      tokenUri: oauth.tokenUri
    });
    const mediaItemId = await seedMediaItem(accountId, 'photo-staggered');

    const mongoUri = mongoServer.getUri();
    const replicaA = await createWebApiReplica(mongoUri);
    const replicaB = await createWebApiReplica(mongoUri);

    nock('https://photoslibrary.googleapis.com')
      .persist()
      .get('/v1/mediaItems/photo-staggered')
      .matchHeader('Authorization', 'Bearer stale_at_v0')
      .reply(401);

    nock('https://photoslibrary.googleapis.com')
      .persist()
      .get('/v1/mediaItems/photo-staggered')
      .matchHeader('Authorization', 'Bearer refreshed_at_v1')
      .reply(200, SAMPLE_MEDIA_ITEM);

    // First, Replica A handles a request and refreshes the token (v0 -> v1).
    const resA = await request(replicaA.server)
      .get(`/api/v1/media-items/${mediaItemId}/urls`)
      .set('Authorization', `Bearer ${authJwt}`);
    expect(resA.statusCode).toBe(200);
    expect(oauth.getRefreshCalls()).toBe(1);

    // Later, Replica B (still holding stale_at_v0 in memory) receives a request.
    // It detects v1 in MongoDB via Versioned Pull without acquiring a lock or calling OAuth again.
    const lockAcquireSpy = jest.spyOn(replicaB.lockStore, 'tryAcquire');
    const resB = await request(replicaB.server)
      .get(`/api/v1/media-items/${mediaItemId}/urls`)
      .set('Authorization', `Bearer ${authJwt}`);

    expect(resB.statusCode).toBe(200);
    expect(oauth.getRefreshCalls()).toBe(1);
    expect(lockAcquireSpy).not.toHaveBeenCalled();

    const credsA = replicaA.gPhotosRepo
      .getGPhotosClientById(accountId)
      .getCredentials();
    const credsB = replicaB.gPhotosRepo
      .getGPhotosClientById(accountId)
      .getCredentials();
    expect(credsA.token).toBe('refreshed_at_v1');
    expect(credsB.token).toBe('refreshed_at_v1');
    expect(credsA.refreshToken).toBe('refreshed_rt_v1');
    expect(credsB.refreshToken).toBe('refreshed_rt_v1');
    expect(credsA.expiresAt?.getTime()).toBe(credsB.expiresAt?.getTime());
    lockAcquireSpy.mockRestore();
  }, 15000);
});
