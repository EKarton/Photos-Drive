import { performance } from 'perf_hooks';
import { mock } from 'jest-mock-extended';
import nock from 'nock';
import {
  ConfigStore,
  GPhotosConfig
} from '../../../../../src/services/core/config/ConfigStore';
import { DistributedLockStore } from '../../../../../src/services/core/locks/DistributedLockStore';
import { GPhotosCredentials } from '../../../../../src/services/core/storage/gphotos/GPhotosClient';
import {
  GPhotosClientsRepository,
  NoGPhotosClientFoundError
} from '../../../../../src/services/core/storage/gphotos/GPhotosClientsRepository';

const gPhotosCredentials1: GPhotosCredentials = {
  token: 'token1',
  tokenUri: 'https://oauth2.googleapis.com/token',
  refreshToken: 'refresh1',
  clientId: 'client_id_1',
  clientSecret: 'client_secret_1'
};

const gPhotosCredentials2: GPhotosCredentials = {
  token: 'token2',
  tokenUri: 'https://oauth2.googleapis.com/token',
  refreshToken: 'refresh2',
  clientId: 'client_id_2',
  clientSecret: 'client_secret_2'
};

const config1: GPhotosConfig = {
  id: '1',
  name: 'bob@gmail.com',
  credentials: gPhotosCredentials1,
  tokenVersion: 0,
  authStatus: 'ACTIVE'
};

const config2: GPhotosConfig = {
  id: '2',
  name: 'sam@gmail.com',
  credentials: gPhotosCredentials2,
  tokenVersion: 0,
  authStatus: 'ACTIVE'
};

describe('GPhotosClientsRepository', () => {
  let mockConfigStore: jest.Mocked<ConfigStore>;
  let mockLockStore: jest.Mocked<DistributedLockStore>;
  let gphotosClientsRepo: GPhotosClientsRepository;

  afterAll(() => {
    nock.cleanAll();
    nock.restore();
  });

  beforeEach(async () => {
    mockConfigStore = mock<ConfigStore>();
    mockLockStore = mock<DistributedLockStore>();
    mockConfigStore.getGPhotosConfigs.mockResolvedValue([config1, config2]);
    mockConfigStore.getGPhotosConfigById.mockResolvedValue(config1);
    mockConfigStore.commitRefreshedCredentials.mockResolvedValue(true);
    mockLockStore.tryAcquire.mockResolvedValue({
      lockKey: 'token_refresh:1',
      owner: 'worker-1',
      fencingToken: 1,
      acquiredAtMs: performance.now(),
      expiresAt: new Date(Date.now() + 30_000)
    });

    gphotosClientsRepo = await GPhotosClientsRepository.buildFromVault(
      mockConfigStore,
      mockLockStore
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
    nock.cleanAll();
  });

  describe('buildFromVault', () => {
    it('should coordinate token refresh and commit refreshed credentials', async () => {
      const newAccessToken = 'new_access_token';
      nock('https://oauth2.googleapis.com')
        .post('/token')
        .reply(200, { access_token: newAccessToken });

      const client = gphotosClientsRepo.getGPhotosClientById('1');
      await client.refreshCredentials();

      expect(mockConfigStore.commitRefreshedCredentials).toHaveBeenCalledWith({
        id: '1',
        expectedTokenVersion: 0,
        fencingToken: 1,
        newCredentials: {
          clientId: 'client_id_1',
          clientSecret: 'client_secret_1',
          refreshToken: 'refresh1',
          token: 'new_access_token',
          tokenUri: 'https://oauth2.googleapis.com/token'
        }
      });
      expect(client.getCredentials().token).toBe(newAccessToken);
    });

    it('should not commit refreshed credentials when OAuth refresh throws', async () => {
      nock('https://oauth2.googleapis.com').post('/token').reply(500);

      const client = gphotosClientsRepo.getGPhotosClientById('1');
      await expect(client.refreshCredentials()).rejects.toThrow();

      expect(mockConfigStore.commitRefreshedCredentials).not.toHaveBeenCalled();
    });
  });

  describe('getGPhotosClientById', () => {
    it('should return the GPhotosClient when found', () => {
      const client = gphotosClientsRepo.getGPhotosClientById('1');

      expect(client.getCredentials()).toEqual(gPhotosCredentials1);
    });

    it('should throw NoGPhotosClientFoundError when client is not found', () => {
      const fnToTest = () =>
        gphotosClientsRepo.getGPhotosClientById('nonexistent');

      expect(fnToTest).toThrow(NoGPhotosClientFoundError);
      expect(fnToTest).toThrow(
        'No google photos client found with id nonexistent'
      );
    });
  });
});
