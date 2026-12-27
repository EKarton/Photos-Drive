import { mock } from 'jest-mock-extended';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ConfigStore } from '../../../../src/services/core/config/ConfigStore';
import {
  DEFAULT_MAX_IDLE_TIME_MS,
  DEFAULT_MAX_POOL_SIZE,
  InMemoryMongoDbClientsRepository,
  MongoDbClientNotFoundError,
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

  describe('getClientFromId', () => {
    it('should return the MongoDB client when it exists', () => {
      const client = mongoDbClientsRepo.getClientFromId('1');

      expect(client).toBeTruthy();
    });

    it('should throw an error when the client does not exist', () => {
      const fnToTest = () => mongoDbClientsRepo.getClientFromId('nonexistent');

      expect(fnToTest).toThrow(MongoDbClientNotFoundError);
      expect(fnToTest).toThrow(
        'Cannot find MongoDB client with id nonexistent'
      );
    });
  });

  describe('listClients', () => {
    it('should return a list of all clients', () => {
      const clients = mongoDbClientsRepo.listClients();
      expect(clients.length).toEqual(2);
    });
  });
});

describe('InMemoryMongoDbClientsRepository', () => {
  let repo: InMemoryMongoDbClientsRepository;
  let mockClient1: MongoClient;
  let mockClient2: MongoClient;

  beforeEach(() => {
    mockClient1 = {} as MongoClient;
    mockClient2 = {} as MongoClient;

    repo = new InMemoryMongoDbClientsRepository([
      ['client1', mockClient1],
      ['client2', mockClient2]
    ]);
  });

  afterEach(() => {
    repo.clear();
  });

  describe('getClientFromId', () => {
    it('should return the client when it exists', () => {
      const result = repo.getClientFromId('client1');
      expect(result).toBe(mockClient1);
    });

    it('should throw an error when the client does not exist', () => {
      const fnToTest = () => repo.getClientFromId('nonexistent');
      expect(fnToTest).toThrow(MongoDbClientNotFoundError);
      expect(fnToTest).toThrow(
        'Cannot find MongoDB client with id nonexistent'
      );
    });
  });

  describe('listClients', () => {
    it('should return all clients in the repository', () => {
      const clients = repo.listClients();
      expect(clients).toEqual([
        ['client1', mockClient1],
        ['client2', mockClient2]
      ]);
    });
  });

  describe('setClient', () => {
    it('should add a new client', () => {
      const newClient = {} as MongoClient;
      repo.setClient('client3', newClient);

      const result = repo.getClientFromId('client3');
      expect(result).toBe(newClient);
    });

    it('should overwrite an existing client', () => {
      const updatedClient = {} as MongoClient;
      repo.setClient('client1', updatedClient);

      const result = repo.getClientFromId('client1');
      expect(result).toBe(updatedClient);
    });
  });

  describe('deleteClient', () => {
    it('should remove the client from the repository', () => {
      repo.deleteClient('client1');

      expect(() => repo.getClientFromId('client1')).toThrow(
        MongoDbClientNotFoundError
      );
    });
  });

  describe('clear', () => {
    it('should remove all clients from the repository', () => {
      repo.clear();
      expect(repo.listClients()).toEqual([]);
    });
  });
});
