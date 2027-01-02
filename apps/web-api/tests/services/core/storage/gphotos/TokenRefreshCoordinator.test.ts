import { performance } from 'perf_hooks';
import { AxiosError, AxiosHeaders, AxiosResponse } from 'axios';
import { mock } from 'jest-mock-extended';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import nock from 'nock';
import {
  ConfigStore,
  GPhotosConfig
} from '../../../../../src/services/core/config/ConfigStore';
import {
  ConfigStoreFromMongoDb,
  DatabaseCollections,
  DatabaseName
} from '../../../../../src/services/core/config/ConfigStoreFromMongoDb';
import { DistributedLockFromMongoDb } from '../../../../../src/services/core/locks/DistributedLockFromMongoDb';
import { DistributedLockStore } from '../../../../../src/services/core/locks/DistributedLockStore';
import { GPhotosCredentials } from '../../../../../src/services/core/storage/gphotos/GPhotosClient';
import { GPhotosClientsRepository } from '../../../../../src/services/core/storage/gphotos/GPhotosClientsRepository';
import {
  ReauthRequiredError,
  TokenRefreshCoordinator,
  TokenRefreshTimeoutError
} from '../../../../../src/services/core/storage/gphotos/TokenRefreshCoordinator';

function makeAxiosStatusError(status: number, data: unknown): AxiosError {
  const response: AxiosResponse = {
    status,
    statusText: String(status),
    headers: {},
    config: { headers: new AxiosHeaders() },
    data
  };
  return new AxiosError(
    `Request failed with status code ${status}`,
    undefined,
    undefined,
    undefined,
    response
  );
}

describe('TokenRefreshCoordinator', () => {
  let mongoServer: MongoMemoryServer;
  let mongoClient: MongoClient;
  let configStore: ConfigStoreFromMongoDb;
  let lockStore: DistributedLockFromMongoDb;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    mongoClient = await MongoClient.connect(mongoServer.getUri());
    configStore = new ConfigStoreFromMongoDb(mongoClient);
    lockStore = new DistributedLockFromMongoDb(mongoClient);
  }, 30000);

  afterAll(async () => {
    nock.cleanAll();
    nock.restore();
    if (mongoClient) {
      await mongoClient.close(true);
    }
    if (mongoServer) {
      await mongoServer.stop({ force: true });
    }
  }, 30000);

  afterEach(() => {
    nock.cleanAll();
  });

  beforeEach(async () => {
    nock.cleanAll();
    const db = mongoClient.db(DatabaseName);
    await db.collection(DatabaseCollections.GPHOTOS_CONFIGS).deleteMany({});
    await db.collection(DatabaseCollections.DISTRIBUTED_LOCKS).deleteMany({});
  });

  async function seedAccount(): Promise<string> {
    const id = new ObjectId();
    await mongoClient
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .insertOne({
        _id: id,
        name: 'user@gmail.com',
        read_write_credentials: {
          token: 'expired_at_1',
          refresh_token: 'rt_1',
          token_uri: 'https://oauth2.googleapis.com/token',
          client_id: 'cid',
          client_secret: 'csec'
        }
      });
    return id.toString();
  }

  it('coalesces 20 parallel intra-process refreshes into 1 upstream call and serves secondary 401s from cache', async () => {
    const accountId = await seedAccount();
    const coordinator = new TokenRefreshCoordinator(configStore, lockStore, {
      waitPollInitialMs: 10,
      waitPollMaxMs: 25,
      maxWaitMs: 5000
    });

    let oauthCalls = 0;
    const doRefresh = async (
      creds: GPhotosCredentials
    ): Promise<GPhotosCredentials> => {
      oauthCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return {
        ...creds,
        token: 'fresh_at_2',
        refreshToken: 'rt_2',
        expiresAt: new Date(Date.now() + 3600_000)
      };
    };

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        coordinator.ensureFreshCredentials(accountId, 0, doRefresh)
      )
    );

    expect(oauthCalls).toBe(1);
    for (const res of results) {
      expect(res.tokenVersion).toBe(1);
      expect(res.credentials.token).toBe('fresh_at_2');
      expect(res.credentials.refreshToken).toBe('rt_2');
    }

    // Secondary in-flight 401 still passing failedVersion=0 returns cached v1 immediately with 0 DB/OAuth calls.
    const spyDb = jest.spyOn(configStore, 'getGPhotosConfigById');
    const cachedRes = await coordinator.ensureFreshCredentials(
      accountId,
      0,
      doRefresh
    );
    expect(cachedRes.credentials.token).toBe('fresh_at_2');
    expect(oauthCalls).toBe(1);
    expect(spyDb).not.toHaveBeenCalled();
    spyDb.mockRestore();
  });

  it('serializes two independent GPhotosClientsRepository instances colliding on the same MongoDB', async () => {
    const accountId = await seedAccount();
    const opts = { waitPollInitialMs: 15, waitPollMaxMs: 30, maxWaitMs: 5000 };
    const repo1 = await GPhotosClientsRepository.buildFromVault(
      configStore,
      lockStore,
      opts
    );
    const repo2 = await GPhotosClientsRepository.buildFromVault(
      configStore,
      lockStore,
      opts
    );

    let tokenCalls = 0;
    nock('https://oauth2.googleapis.com')
      .post('/token')
      .delay(40)
      .reply(200, () => {
        tokenCalls += 1;
        return {
          access_token: 'rotated_at_2',
          refresh_token: 'rotated_rt_2',
          expires_in: 3600
        };
      });

    nock('https://photoslibrary.googleapis.com')
      .get('/v1/mediaItems/item1')
      .times(2)
      .matchHeader('Authorization', 'Bearer expired_at_1')
      .reply(401);

    nock('https://photoslibrary.googleapis.com')
      .get('/v1/mediaItems/item1')
      .times(2)
      .matchHeader('Authorization', 'Bearer rotated_at_2')
      .reply(200, {
        id: 'item1',
        baseUrl: 'https://lh3.googleusercontent.com/item1',
        mimeType: 'image/jpeg',
        filename: 'item1.jpg'
      });

    const [res1, res2] = await Promise.all([
      repo1.getGPhotosClientById(accountId).getMediaItem('item1'),
      repo2.getGPhotosClientById(accountId).getMediaItem('item1')
    ]);

    expect(tokenCalls).toBe(1);
    expect(res1.baseUrl).toBe('https://lh3.googleusercontent.com/item1');
    expect(res2.baseUrl).toBe('https://lh3.googleusercontent.com/item1');
    expect(
      repo1.getGPhotosClientById(accountId).getCredentials().refreshToken
    ).toBe('rotated_rt_2');
    expect(
      repo2.getGPhotosClientById(accountId).getCredentials().refreshToken
    ).toBe('rotated_rt_2');
  });

  it('adopts fresher version from DB via quick version check without acquiring lock', async () => {
    const accountId = await seedAccount();
    await configStore.commitRefreshedCredentials({
      id: accountId,
      expectedTokenVersion: 0,
      fencingToken: 1,
      newCredentials: {
        token: 'already_fresh_at',
        refreshToken: 'rt_2',
        tokenUri: 'https://oauth2.googleapis.com/token',
        clientId: 'cid',
        clientSecret: 'csec'
      }
    });

    const coordinator = new TokenRefreshCoordinator(configStore, lockStore);
    const lockSpy = jest.spyOn(lockStore, 'tryAcquire');
    const doRefresh = jest.fn();

    const updated = await coordinator.ensureFreshCredentials(
      accountId,
      0,
      doRefresh
    );
    expect(updated.credentials.token).toBe('already_fresh_at');
    expect(updated.tokenVersion).toBe(1);
    expect(lockSpy).not.toHaveBeenCalled();
    expect(doRefresh).not.toHaveBeenCalled();
    lockSpy.mockRestore();
  });

  it('marks REAUTH_REQUIRED on 400 invalid_grant, enforces cooldown, and self-heals after reauthorize', async () => {
    const accountId = await seedAccount();
    const coordinator = new TokenRefreshCoordinator(configStore, lockStore, {
      reauthRecheckCooldownMs: 60_000
    });

    const invalidGrantErr = makeAxiosStatusError(400, {
      error: 'invalid_grant'
    });
    await expect(
      coordinator.ensureFreshCredentials(accountId, 0, async () => {
        throw invalidGrantErr;
      })
    ).rejects.toThrow(ReauthRequiredError);

    expect((await configStore.getGPhotosConfigById(accountId)).authStatus).toBe(
      'REAUTH_REQUIRED'
    );

    // During cooldown, fails fast from cache without touching DB.
    const spyDb = jest.spyOn(configStore, 'getGPhotosConfigById');
    await expect(
      coordinator.ensureFreshCredentials(accountId, 0, async () => {
        throw new Error('should not be called');
      })
    ).rejects.toThrow(ReauthRequiredError);
    expect(spyDb).not.toHaveBeenCalled();
    spyDb.mockRestore();

    // A fresh worker sees REAUTH_REQUIRED directly from DB initial check.
    const worker2 = new TokenRefreshCoordinator(configStore, lockStore, {
      reauthRecheckCooldownMs: 0
    });
    await expect(
      worker2.ensureFreshCredentials(accountId, 0, async () => {
        throw new Error('should not be called');
      })
    ).rejects.toThrow(ReauthRequiredError);

    // User runs CLI `config reauthorize gphotos` (bumps token_version + resets ACTIVE).
    await mongoClient
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .updateOne(
        { _id: new ObjectId(accountId) },
        {
          $set: {
            read_write_credentials: {
              token: 'reauthorized_at',
              refresh_token: 'reauthorized_rt',
              token_uri: 'https://oauth2.googleapis.com/token',
              client_id: 'cid',
              client_secret: 'csec'
            },
            auth_status: 'ACTIVE'
          },
          $inc: { token_version: 1 }
        }
      );

    // After cooldown expires (0ms on worker2), coordinator self-heals automatically.
    const recovered = await worker2.ensureFreshCredentials(
      accountId,
      0,
      async () => {
        throw new Error('should not refresh');
      }
    );
    expect(recovered.credentials.token).toBe('reauthorized_at');
    expect(recovered.authStatus).toBe('ACTIVE');
  });

  it('releases lock immediately on transient 503 without marking REAUTH_REQUIRED', async () => {
    const accountId = await seedAccount();
    const coordinator = new TokenRefreshCoordinator(configStore, lockStore);

    await expect(
      coordinator.ensureFreshCredentials(accountId, 0, async () => {
        throw makeAxiosStatusError(503, { error: 'temporarily_unavailable' });
      })
    ).rejects.toThrow('503');

    expect((await configStore.getGPhotosConfigById(accountId)).authStatus).toBe(
      'ACTIVE'
    );
    const lockInfo = await lockStore.getLockInfo(`token_refresh:${accountId}`);
    expect(lockInfo?.owner).toBeNull();
    expect(lockInfo?.expiresAt.getTime()).toBe(0);
  });

  it('handles double-check inside lock, zombie fencing, headroom retry, waiter REAUTH_REQUIRED, and timeout', async () => {
    const baseConfig: GPhotosConfig = {
      id: 'acct-1',
      name: 'u@g.com',
      credentials: {
        token: 'at1',
        refreshToken: 'rt1',
        tokenUri: 'https://oauth2.googleapis.com/token',
        clientId: 'cid',
        clientSecret: 'csec'
      },
      tokenVersion: 0,
      authStatus: 'ACTIVE'
    };

    // 1. Double-check inside lock sees fresh v1 -> skips OAuth call.
    const mockConfig1 = mock<ConfigStore>();
    const mockLock1 = mock<DistributedLockStore>();
    mockConfig1.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce({ ...baseConfig, tokenVersion: 1 });
    mockLock1.tryAcquire.mockResolvedValueOnce({
      lockKey: 'token_refresh:acct-1',
      owner: 'o1',
      fencingToken: 1,
      acquiredAtMs: performance.now(),
      expiresAt: new Date(Date.now() + 30_000)
    });
    const coord1 = new TokenRefreshCoordinator(mockConfig1, mockLock1);
    const res1 = await coord1.ensureFreshCredentials('acct-1', 0, jest.fn());
    expect(res1.tokenVersion).toBe(1);
    expect(mockLock1.release).toHaveBeenCalledTimes(1);

    // 2. Double-check inside lock sees REAUTH_REQUIRED.
    const mockConfig2 = mock<ConfigStore>();
    const mockLock2 = mock<DistributedLockStore>();
    mockConfig2.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce({ ...baseConfig, authStatus: 'REAUTH_REQUIRED' });
    mockLock2.tryAcquire.mockResolvedValueOnce({
      lockKey: 'token_refresh:acct-1',
      owner: 'o1',
      fencingToken: 1,
      acquiredAtMs: performance.now(),
      expiresAt: new Date(Date.now() + 30_000)
    });
    const coord2 = new TokenRefreshCoordinator(mockConfig2, mockLock2);
    await expect(
      coord2.ensureFreshCredentials('acct-1', 0, jest.fn())
    ).rejects.toThrow(ReauthRequiredError);

    // 3. Zombie fencing (commitRefreshedCredentials returns false -> adopts DB winner).
    const mockConfig3 = mock<ConfigStore>();
    const mockLock3 = mock<DistributedLockStore>();
    const winnerConfig: GPhotosConfig = {
      ...baseConfig,
      tokenVersion: 2,
      credentials: { ...baseConfig.credentials, token: 'winner_at' }
    };
    mockConfig3.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce(winnerConfig);
    mockLock3.tryAcquire.mockResolvedValueOnce({
      lockKey: 'token_refresh:acct-1',
      owner: 'o1',
      fencingToken: 1,
      acquiredAtMs: performance.now(),
      expiresAt: new Date(Date.now() + 30_000)
    });
    mockConfig3.commitRefreshedCredentials.mockResolvedValueOnce(false);
    const coord3 = new TokenRefreshCoordinator(mockConfig3, mockLock3);
    const res3 = await coord3.ensureFreshCredentials(
      'acct-1',
      0,
      async (c) => ({ ...c, token: 'zombie_at' })
    );
    expect(res3.credentials.token).toBe('winner_at');

    // 4. Lease headroom exhausted before OAuth call -> retries and succeeds on next attempt.
    const mockConfig4 = mock<ConfigStore>();
    const mockLock4 = mock<DistributedLockStore>();
    mockConfig4.getGPhotosConfigById.mockResolvedValue(baseConfig);
    mockLock4.tryAcquire
      .mockResolvedValueOnce({
        lockKey: 'token_refresh:acct-1',
        owner: 'o1',
        fencingToken: 1,
        acquiredAtMs: performance.now() - 25_000, // stale headroom
        expiresAt: new Date(Date.now() + 5_000)
      })
      .mockResolvedValueOnce({
        lockKey: 'token_refresh:acct-1',
        owner: 'o2',
        fencingToken: 2,
        acquiredAtMs: performance.now(),
        expiresAt: new Date(Date.now() + 30_000)
      });
    mockConfig4.commitRefreshedCredentials.mockResolvedValueOnce(true);
    const coord4 = new TokenRefreshCoordinator(mockConfig4, mockLock4);
    const res4 = await coord4.ensureFreshCredentials(
      'acct-1',
      0,
      async (c) => ({ ...c, token: 'at_retry' })
    );
    expect(res4.credentials.token).toBe('at_retry');
    expect(mockLock4.release).toHaveBeenCalledTimes(2);

    // 5. Waiter sees fresh token committed by another holder while polling.
    const mockConfig5a = mock<ConfigStore>();
    const mockLock5a = mock<DistributedLockStore>();
    mockConfig5a.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce({ ...baseConfig, tokenVersion: 1 });
    mockLock5a.tryAcquire.mockResolvedValueOnce(null);
    const coord5a = new TokenRefreshCoordinator(mockConfig5a, mockLock5a);
    const res5a = await coord5a.ensureFreshCredentials('acct-1', 0, jest.fn());
    expect(res5a.tokenVersion).toBe(1);

    // 6. Waiter sees REAUTH_REQUIRED while polling.
    const mockConfig5 = mock<ConfigStore>();
    const mockLock5 = mock<DistributedLockStore>();
    mockConfig5.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce({ ...baseConfig, authStatus: 'REAUTH_REQUIRED' });
    mockLock5.tryAcquire.mockResolvedValueOnce(null);
    const coord5 = new TokenRefreshCoordinator(mockConfig5, mockLock5);
    await expect(
      coord5.ensureFreshCredentials('acct-1', 0, jest.fn())
    ).rejects.toThrow(ReauthRequiredError);

    // 7. Waiter hits TokenRefreshTimeoutError when lock never clears (also exercises default sleep).
    const mockConfig6 = mock<ConfigStore>();
    const mockLock6 = mock<DistributedLockStore>();
    mockConfig6.getGPhotosConfigById.mockResolvedValue(baseConfig);
    mockLock6.tryAcquire.mockResolvedValue(null);
    const coord6 = new TokenRefreshCoordinator(mockConfig6, mockLock6, {
      waitPollInitialMs: 5,
      waitPollMaxMs: 10,
      maxWaitMs: 25
    });
    await expect(
      coord6.ensureFreshCredentials('acct-1', 0, jest.fn())
    ).rejects.toThrow(TokenRefreshTimeoutError);

    // 8. Zombie fencing winner marked REAUTH_REQUIRED throws ReauthRequiredError.
    const mockConfig8 = mock<ConfigStore>();
    const mockLock8 = mock<DistributedLockStore>();
    mockConfig8.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce({ ...baseConfig, authStatus: 'REAUTH_REQUIRED' });
    mockLock8.tryAcquire.mockResolvedValueOnce({
      lockKey: 'token_refresh:acct-1',
      owner: 'o1',
      fencingToken: 1,
      acquiredAtMs: performance.now(),
      expiresAt: new Date(Date.now() + 30_000)
    });
    mockConfig8.commitRefreshedCredentials.mockResolvedValueOnce(false);
    const coord8 = new TokenRefreshCoordinator(mockConfig8, mockLock8);
    await expect(
      coord8.ensureFreshCredentials('acct-1', 0, async (c) => ({
        ...c,
        token: 'zombie'
      }))
    ).rejects.toThrow(ReauthRequiredError);

    // 9. invalid_grant after concurrent rotation/reauthorize adopts fresher ACTIVE credentials.
    const mockConfig9 = mock<ConfigStore>();
    const mockLock9 = mock<DistributedLockStore>();
    const rotatedConfig: GPhotosConfig = {
      ...baseConfig,
      tokenVersion: 1,
      credentials: {
        ...baseConfig.credentials,
        token: 'rotated_at',
        refreshToken: 'rotated_rt'
      },
      authStatus: 'ACTIVE'
    };
    mockConfig9.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce(rotatedConfig);
    mockLock9.tryAcquire.mockResolvedValueOnce({
      lockKey: 'token_refresh:acct-1',
      owner: 'o1',
      fencingToken: 1,
      acquiredAtMs: performance.now(),
      expiresAt: new Date(Date.now() + 30_000)
    });
    mockLock9.release.mockRejectedValueOnce(
      new Error('transient release fail')
    );
    const coord9 = new TokenRefreshCoordinator(mockConfig9, mockLock9);
    const res9 = await coord9.ensureFreshCredentials('acct-1', 0, async () => {
      throw makeAxiosStatusError(400, { error: 'invalid_grant' });
    });
    expect(res9.credentials.token).toBe('rotated_at');
    expect(mockConfig9.markGPhotosReauthRequired).toHaveBeenCalledWith({
      id: 'acct-1',
      expectedTokenVersion: 0
    });

    // 10. Expired DB version (v1 in the past) is NOT adopted; refreshes to v2 in one shot.
    const mockConfig10 = mock<ConfigStore>();
    const mockLock10 = mock<DistributedLockStore>();
    const expiredV1: GPhotosConfig = {
      ...baseConfig,
      tokenVersion: 1,
      credentials: {
        ...baseConfig.credentials,
        token: 'expired_v1',
        expiresAt: new Date(Date.now() - 60_000)
      }
    };
    mockConfig10.getGPhotosConfigById
      .mockResolvedValueOnce(expiredV1)
      .mockResolvedValueOnce(expiredV1);
    mockLock10.tryAcquire.mockResolvedValueOnce({
      lockKey: 'token_refresh:acct-1',
      owner: 'o1',
      fencingToken: 2,
      acquiredAtMs: performance.now(),
      expiresAt: new Date(Date.now() + 30_000)
    });
    mockConfig10.commitRefreshedCredentials.mockResolvedValueOnce(true);
    const coord10 = new TokenRefreshCoordinator(mockConfig10, mockLock10);
    const res10 = await coord10.ensureFreshCredentials(
      'acct-1',
      0,
      async (c) => ({
        ...c,
        token: 'fresh_v2',
        expiresAt: new Date(Date.now() + 3_600_000)
      })
    );
    expect(res10.tokenVersion).toBe(2);
    expect(res10.credentials.token).toBe('fresh_v2');

    // 11. Final DB check right at deadline adopts fresh token or detects REAUTH_REQUIRED.
    const mockConfig11 = mock<ConfigStore>();
    const mockLock11 = mock<DistributedLockStore>();
    mockConfig11.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce({ ...baseConfig, tokenVersion: 1 });
    const coord11 = new TokenRefreshCoordinator(mockConfig11, mockLock11, {
      maxWaitMs: 0
    });
    const res11 = await coord11.ensureFreshCredentials('acct-1', 0, jest.fn());
    expect(res11.tokenVersion).toBe(1);

    const mockConfig12 = mock<ConfigStore>();
    const mockLock12 = mock<DistributedLockStore>();
    mockConfig12.getGPhotosConfigById
      .mockResolvedValueOnce(baseConfig)
      .mockResolvedValueOnce({ ...baseConfig, authStatus: 'REAUTH_REQUIRED' });
    const coord12 = new TokenRefreshCoordinator(mockConfig12, mockLock12, {
      maxWaitMs: 0
    });
    await expect(
      coord12.ensureFreshCredentials('acct-1', 0, jest.fn())
    ).rejects.toThrow(ReauthRequiredError);
  });
});
