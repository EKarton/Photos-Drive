import { mock } from 'jest-mock-extended';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ConfigStore } from '../../../../src/services/core/config/ConfigStore';
import {
  DEFAULT_MAX_IDLE_TIME_MS,
  DEFAULT_MAX_POOL_SIZE,
  MongoDbClientsStoreImpl
} from '../../../../src/services/core/databases/MongoDbClientsStore';

describe('MongoDbClientsRepositoryImpl', () => {
  let mongoServer: MongoMemoryServer;
  let mockConfigStore: jest.Mocked<ConfigStore>;
  let mongoDbClientsRepo: MongoDbClientsStoreImpl;
  let connectSpy: jest.SpyInstance;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
  }, 20000);

  afterAll(async () => {
    if (mongoServer) {
      await mongoServer.stop({ force: true });
    }
  }, 20000);

  beforeEach(async () => {
    connectSpy = jest.spyOn(MongoClient.prototype, 'connect');

    // Create a mocked implementation of Vault
    mockConfigStore = mock<ConfigStore>();
    mockConfigStore.getMongoDbConfigs.mockResolvedValue([
      {
        id: '1',
        name: 'bob@gmail.com',
        connectionString: mongoServer.getUri()
      },
      {
        id: '2',
        name: 'sam@gmail.com',
        connectionString: mongoServer.getUri()
      }
    ]);

    // Build the repository from the mocked vault
    mongoDbClientsRepo =
      await MongoDbClientsStoreImpl.buildFromVault(mockConfigStore);
  });

  afterEach(async () => {
    if (mongoDbClientsRepo) {
      await Promise.all(
        mongoDbClientsRepo.listClients().map(([, client]) => client.close(true))
      );
    }
    jest.restoreAllMocks();
  });

  describe('buildFromVault', () => {
    it('should configure bounded connection pools and eagerly connect all clients', async () => {
      expect(connectSpy).toHaveBeenCalledTimes(2);

      for (const [, client] of mongoDbClientsRepo.listClients()) {
        expect(client.options.maxPoolSize).toBe(DEFAULT_MAX_POOL_SIZE);
        expect(client.options.maxIdleTimeMS).toBe(DEFAULT_MAX_IDLE_TIME_MS);
        const pingResult = await client.db('admin').command({ ping: 1 });
        expect(pingResult.ok).toBe(1);
      }
    });
  });

  describe('listClients', () => {
    it('should return a list of all clients', () => {
      const clients = mongoDbClientsRepo.listClients();
      expect(clients.length).toEqual(2);
    });
  });
});
