import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { UpdateGPhotosConfigRequest } from '../../../../src/services/core/config/ConfigStore';
import {
  ConfigStoreFromMongoDb,
  DatabaseCollections,
  DatabaseName
} from '../../../../src/services/core/config/ConfigStoreFromMongoDb';

describe('ConfigStoreFromMongoDb', () => {
  let mongoServer: MongoMemoryServer;
  let mongoClient: MongoClient;
  let vaultStore: ConfigStoreFromMongoDb;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    mongoClient = await MongoClient.connect(mongoServer.getUri());
    vaultStore = new ConfigStoreFromMongoDb(mongoClient);
  }, 30000);

  afterAll(async () => {
    if (mongoClient) {
      await mongoClient.close(true);
    }
    if (mongoServer) {
      await mongoServer.stop({ force: true });
    }
  }, 30000);

  beforeEach(async () => {
    const db = mongoClient.db(DatabaseName);
    await db.collection(DatabaseCollections.MONGODB_CONFIGS).deleteMany({});
    await db.collection(DatabaseCollections.GPHOTOS_CONFIGS).deleteMany({});
    await db.collection(DatabaseCollections.ROOT_ALBUM).deleteMany({});
  });

  describe('getMongoDbConfigs', () => {
    it('should return MongoDB clients', async () => {
      const testClients = [
        {
          _id: new ObjectId(),
          name: 'bob@gmail.com',
          read_only_connection_string: 'mongodb://localhost:27017'
        },
        {
          _id: new ObjectId(),
          name: 'sam@gmail.com',
          read_only_connection_string: 'mongodb://localhost:27018'
        }
      ];
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.MONGODB_CONFIGS)
        .insertMany(testClients);

      const result = await vaultStore.getMongoDbConfigs();

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        id: testClients[0]._id.toString(),
        name: 'bob@gmail.com',
        connectionString: 'mongodb://localhost:27017'
      });
      expect(result[1]).toEqual({
        id: testClients[1]._id.toString(),
        name: 'sam@gmail.com',
        connectionString: 'mongodb://localhost:27018'
      });
    });
  });

  describe('getGPhotosConfigs', () => {
    it('should return GPhotos clients including legacy defaults and optional metadata', async () => {
      const expiresAt = new Date('2026-12-26T05:00:00.000Z');
      const testClients = [
        {
          _id: new ObjectId(),
          name: 'bob@gmail.com',
          read_write_credentials: {
            token: 'token1',
            token_uri: 'google.com',
            refresh_token: 'refresh1',
            client_id: 'id1',
            client_secret: 'secret1'
          }
        },
        {
          _id: new ObjectId(),
          name: 'sam@gmail.com',
          read_write_credentials: {
            token: 'token2',
            token_uri: 'google.com',
            refresh_token: 'refresh2',
            client_id: 'id2',
            client_secret: 'secret2',
            expires_at: expiresAt
          },
          token_version: 3,
          last_fencing_token: 7,
          auth_status: 'REAUTH_REQUIRED'
        }
      ];
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .insertMany(testClients);

      const configs = await vaultStore.getGPhotosConfigs();

      expect(configs).toHaveLength(2);
      expect(configs[0]).toEqual({
        id: testClients[0]._id.toString(),
        name: 'bob@gmail.com',
        credentials: {
          token: 'token1',
          tokenUri: 'google.com',
          refreshToken: 'refresh1',
          clientId: 'id1',
          clientSecret: 'secret1'
        },
        tokenVersion: 0,
        lastFencingToken: 0,
        authStatus: 'ACTIVE'
      });
      expect(configs[1]).toEqual({
        id: testClients[1]._id.toString(),
        name: 'sam@gmail.com',
        credentials: {
          token: 'token2',
          tokenUri: 'google.com',
          refreshToken: 'refresh2',
          clientId: 'id2',
          clientSecret: 'secret2',
          expiresAt
        },
        tokenVersion: 3,
        lastFencingToken: 7,
        authStatus: 'REAUTH_REQUIRED'
      });
    });
  });

  describe('getGPhotosConfigById', () => {
    it('should return a single GPhotos config by id', async () => {
      const id = new ObjectId();
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .insertOne({
          _id: id,
          name: 'bob@gmail.com',
          read_write_credentials: {
            token: 'token1',
            token_uri: 'google.com',
            refresh_token: 'refresh1',
            client_id: 'id1',
            client_secret: 'secret1'
          }
        });

      const config = await vaultStore.getGPhotosConfigById(id.toString());
      expect(config.id).toBe(id.toString());
      expect(config.tokenVersion).toBe(0);
      expect(config.authStatus).toBe('ACTIVE');
    });

    it('should throw when config id is not found', async () => {
      const missingId = new ObjectId().toString();
      await expect(vaultStore.getGPhotosConfigById(missingId)).rejects.toThrow(
        `Could not find ${missingId} in config`
      );
    });
  });

  describe('updateGPhotosConfig', () => {
    it('should update GPhotos config with new credentials, bump token_version, and reset auth_status', async () => {
      const testConfig = {
        _id: new ObjectId(),
        name: 'test@gmail.com',
        read_write_credentials: {
          token: 'old_token',
          token_uri: 'old_uri',
          refresh_token: 'old_refresh',
          client_id: 'old_id',
          client_secret: 'old_secret'
        },
        auth_status: 'REAUTH_REQUIRED'
      };
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .insertOne(testConfig);

      const expiresAt = new Date('2026-12-26T06:00:00.000Z');
      const request: UpdateGPhotosConfigRequest = {
        id: testConfig._id.toString(),
        newCredentials: {
          token: 'new_token',
          tokenUri: 'new_uri',
          refreshToken: 'new_refresh',
          clientId: 'new_id',
          clientSecret: 'new_secret',
          expiresAt
        }
      };
      await vaultStore.updateGPhotosConfig(request);

      const updatedConfig = await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .findOne({ _id: testConfig._id });
      expect(updatedConfig).toBeDefined();
      expect(updatedConfig?.read_write_credentials).toEqual({
        token: 'new_token',
        token_uri: 'new_uri',
        refresh_token: 'new_refresh',
        client_id: 'new_id',
        client_secret: 'new_secret',
        expires_at: expiresAt
      });
      expect(updatedConfig?.token_version).toBe(1);
      expect(updatedConfig?.auth_status).toBe('ACTIVE');
    });

    it('should throw an error when config is not found', async () => {
      const nonExistentId = new ObjectId();
      const request: UpdateGPhotosConfigRequest = {
        id: nonExistentId.toString(),
        newCredentials: {
          token: 'new_token',
          tokenUri: 'new_uri',
          refreshToken: 'new_refresh',
          clientId: 'new_id',
          clientSecret: 'new_secret'
        }
      };

      await expect(vaultStore.updateGPhotosConfig(request)).rejects.toThrow(
        `Could not find ${nonExistentId.toString()} in config`
      );
    });

    it('should not update if newCredentials is not provided', async () => {
      const testConfig = {
        _id: new ObjectId(),
        name: 'test@gmail.com',
        read_write_credentials: {
          token: 'old_token',
          token_uri: 'old_uri',
          refresh_token: 'old_refresh',
          client_id: 'old_id',
          client_secret: 'old_secret'
        }
      };
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .insertOne(testConfig);

      const request: UpdateGPhotosConfigRequest = {
        id: testConfig._id.toString()
      };
      await vaultStore.updateGPhotosConfig(request);

      const updatedConfig = await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .findOne({ _id: testConfig._id });
      expect(updatedConfig).toBeDefined();
      expect(updatedConfig?.read_write_credentials).toEqual(
        testConfig.read_write_credentials
      );
    });
  });

  describe('commitRefreshedCredentials', () => {
    it('lazily upgrades legacy doc (v0 -> v1), supports v1 -> v2, and fences stale version/fencingToken', async () => {
      const id = new ObjectId();
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .insertOne({
          _id: id,
          name: 'bob@gmail.com',
          read_write_credentials: {
            token: 'old_token',
            token_uri: 'https://oauth2.googleapis.com/token',
            refresh_token: 'rt1',
            client_id: 'cid',
            client_secret: 'csec'
          }
        });

      const exp1 = new Date('2026-12-26T05:00:00.000Z');
      const ok1 = await vaultStore.commitRefreshedCredentials({
        id: id.toString(),
        expectedTokenVersion: 0,
        fencingToken: 2,
        newCredentials: {
          token: 'at2',
          refreshToken: 'rt2',
          tokenUri: 'https://oauth2.googleapis.com/token',
          clientId: 'cid',
          clientSecret: 'csec',
          expiresAt: exp1
        }
      });
      expect(ok1).toBe(true);

      const after1 = await vaultStore.getGPhotosConfigById(id.toString());
      expect(after1.tokenVersion).toBe(1);
      expect(after1.lastFencingToken).toBe(2);
      expect(after1.credentials.token).toBe('at2');
      expect(after1.credentials.refreshToken).toBe('rt2');
      expect(after1.credentials.expiresAt).toEqual(exp1);

      // Zombie with stale fencingToken (1 < 2) or stale version (0 != 1) is rejected.
      const rejectedVersion = await vaultStore.commitRefreshedCredentials({
        id: id.toString(),
        expectedTokenVersion: 0,
        fencingToken: 5,
        newCredentials: {
          token: 'zombie',
          refreshToken: 'rt_zombie',
          tokenUri: 'https://oauth2.googleapis.com/token',
          clientId: 'cid',
          clientSecret: 'csec'
        }
      });
      expect(rejectedVersion).toBe(false);

      const rejectedFencing = await vaultStore.commitRefreshedCredentials({
        id: id.toString(),
        expectedTokenVersion: 1,
        fencingToken: 2,
        newCredentials: {
          token: 'zombie2',
          refreshToken: 'rt_zombie2',
          tokenUri: 'https://oauth2.googleapis.com/token',
          clientId: 'cid',
          clientSecret: 'csec'
        }
      });
      expect(rejectedFencing).toBe(false);

      // Valid v1 -> v2 with higher fencingToken succeeds (without expiresAt).
      const ok2 = await vaultStore.commitRefreshedCredentials({
        id: id.toString(),
        expectedTokenVersion: 1,
        fencingToken: 3,
        newCredentials: {
          token: 'at3',
          refreshToken: 'rt3',
          tokenUri: 'https://oauth2.googleapis.com/token',
          clientId: 'cid',
          clientSecret: 'csec'
        }
      });
      expect(ok2).toBe(true);
      const after2 = await vaultStore.getGPhotosConfigById(id.toString());
      expect(after2.tokenVersion).toBe(2);
      expect(after2.lastFencingToken).toBe(3);
      expect(after2.credentials.token).toBe('at3');
      expect(after2.credentials.expiresAt).toBeUndefined();
    });
  });

  describe('markGPhotosReauthRequired', () => {
    it('marks REAUTH_REQUIRED only when expectedTokenVersion matches', async () => {
      const id = new ObjectId();
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.GPHOTOS_CONFIGS)
        .insertOne({
          _id: id,
          name: 'bob@gmail.com',
          read_write_credentials: {
            token: 'at1',
            token_uri: 'https://oauth2.googleapis.com/token',
            refresh_token: 'rt1',
            client_id: 'cid',
            client_secret: 'csec'
          }
        });

      await vaultStore.markGPhotosReauthRequired({
        id: id.toString(),
        expectedTokenVersion: 99
      });
      expect(
        (await vaultStore.getGPhotosConfigById(id.toString())).authStatus
      ).toBe('ACTIVE');

      await vaultStore.markGPhotosReauthRequired({
        id: id.toString(),
        expectedTokenVersion: 0
      });
      expect(
        (await vaultStore.getGPhotosConfigById(id.toString())).authStatus
      ).toBe('REAUTH_REQUIRED');
    });
  });

  describe('getVectorStoreConfigs', () => {
    beforeEach(async () => {
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.VECTOR_STORE_CONFIGS)
        .deleteMany({});
    });

    it('should return only configs of type MONGO_DB', async () => {
      const validConfig = {
        _id: new ObjectId(),
        name: 'Mongo Vector Store Config',
        type: 'mongodb-vector-store-type',
        read_only_connection_string: 'mongodb://localhost:27019'
      };
      const otherConfig = {
        _id: new ObjectId(),
        name: 'Other Vector Store Config',
        type: 'some-other-type',
        read_only_connection_string: 'mongodb://localhost:27020'
      };

      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.VECTOR_STORE_CONFIGS)
        .insertMany([validConfig, otherConfig]);

      const result = await vaultStore.getVectorStoreConfigs();

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: validConfig._id.toString(),
        name: validConfig.name,
        connectionString: validConfig.read_only_connection_string
      });
    });

    it('should return an empty array if there are no configs', async () => {
      const result = await vaultStore.getVectorStoreConfigs();
      expect(result).toEqual([]);
    });

    it('should return an empty array if no configs match MONGO_DB type', async () => {
      const nonMatchingConfig = {
        _id: new ObjectId(),
        name: 'Non-Mongo Config',
        type: 'non-mongo-type',
        read_only_connection_string: 'mongodb://localhost:27021'
      };

      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.VECTOR_STORE_CONFIGS)
        .insertOne(nonMatchingConfig);

      const result = await vaultStore.getVectorStoreConfigs();
      expect(result).toEqual([]);
    });
  });

  describe('getRootAlbumId', () => {
    it('should return the root album ID', async () => {
      const rootAlbum = {
        client_id: new ObjectId(),
        object_id: new ObjectId()
      };
      await mongoClient
        .db(DatabaseName)
        .collection(DatabaseCollections.ROOT_ALBUM)
        .insertOne(rootAlbum);

      const result = await vaultStore.getRootAlbumId();

      expect(result).toEqual({
        clientId: rootAlbum.client_id.toString(),
        objectId: rootAlbum.object_id.toString()
      });
    });

    it('should throw an error when no root album is found', async () => {
      await expect(vaultStore.getRootAlbumId()).rejects.toThrow(
        'No root album found!'
      );
    });
  });
});
