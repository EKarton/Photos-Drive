/* eslint-disable security/detect-non-literal-fs-filename */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { UpdateGPhotosConfigRequest } from '../../../../src/services/core/config/ConfigStore';
import {
  ConfigStoreFromFile,
  SectionTypes
} from '../../../../src/services/core/config/ConfigStoreFromFile';
import { DistributedLockFromFile } from '../../../../src/services/core/locks/DistributedLockFromFile';

describe('ConfigStoreFromFile', () => {
  let tempDir: string;
  let tempConfigPath: string;
  let vaultStore: ConfigStoreFromFile;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-file-test-'));
    tempConfigPath = path.join(tempDir, 'test-config.ini');

    const testConfig =
      '[1]\n' +
      `type = ${SectionTypes.MONGODB_CONFIG}\n` +
      'name = bob@gmail.com\n' +
      'read_only_connection_string = localhost:8080\n' +
      '\n' +
      '[2]\n' +
      `type = ${SectionTypes.GPHOTOS_CONFIG}\n` +
      'name = sam@gmail.com\n' +
      'read_write_credentials_token = test_access_token\n' +
      'read_write_credentials_token_uri = https://oauth2.googleapis.com/token\n' +
      'read_write_credentials_refresh_token = test_refresh_token\n' +
      'read_write_credentials_client_id = test_client_id\n' +
      'read_write_credentials_client_secret = test_client_secret\n' +
      '\n' +
      '[3]\n' +
      `type = ${SectionTypes.ROOT_ALBUM}\n` +
      'client_id = 1\n' +
      'object_id = 123\n' +
      '\n' +
      '[4]\n' +
      'type = invalid-section';
    fs.writeFileSync(tempConfigPath, testConfig);

    vaultStore = new ConfigStoreFromFile(tempConfigPath);
  });

  afterEach(async () => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('getMongoDbConfigs', () => {
    it('should return MongoDB clients for valid sections', async () => {
      const clients = await vaultStore.getMongoDbConfigs();

      expect(clients.length).toEqual(1);
      expect(clients[0]).toEqual({
        id: '1',
        name: 'bob@gmail.com',
        connectionString: 'localhost:8080'
      });
    });
  });

  describe('getGPhotosConfigs & getGPhotosConfigById', () => {
    it('should read legacy read_write_credentials_* keys with safe defaults', async () => {
      const clients = await vaultStore.getGPhotosConfigs();

      expect(clients.length).toEqual(1);
      expect(clients[0]).toEqual({
        id: '2',
        name: 'sam@gmail.com',
        credentials: {
          token: 'test_access_token',
          tokenUri: 'https://oauth2.googleapis.com/token',
          refreshToken: 'test_refresh_token',
          clientId: 'test_client_id',
          clientSecret: 'test_client_secret'
        },
        tokenVersion: 0,
        lastFencingToken: 0,
        authStatus: 'ACTIVE'
      });
    });

    it('should read canonical CLI read_write_* keys and optional metadata', async () => {
      const expiresAt = new Date('2026-12-26T05:00:00.000Z');
      fs.writeFileSync(
        tempConfigPath,
        '[2]\n' +
          `type = ${SectionTypes.GPHOTOS_CONFIG}\n` +
          'name = cli@gmail.com\n' +
          'read_write_token = cli_at\n' +
          'read_write_refresh_token = cli_rt\n' +
          'read_write_token_uri = https://oauth2.googleapis.com/token\n' +
          'read_write_client_id = cli_cid\n' +
          'read_write_client_secret = cli_csec\n' +
          `read_write_expires_at = ${expiresAt.toISOString()}\n` +
          'token_version = 4\n' +
          'last_fencing_token = 9\n' +
          'auth_status = REAUTH_REQUIRED\n'
      );

      const config = await vaultStore.getGPhotosConfigById('2');
      expect(config).toEqual({
        id: '2',
        name: 'cli@gmail.com',
        credentials: {
          token: 'cli_at',
          refreshToken: 'cli_rt',
          tokenUri: 'https://oauth2.googleapis.com/token',
          clientId: 'cli_cid',
          clientSecret: 'cli_csec',
          expiresAt
        },
        tokenVersion: 4,
        lastFencingToken: 9,
        authStatus: 'REAUTH_REQUIRED'
      });
    });

    it('falls back to 0 when token_version is non-numeric', async () => {
      fs.writeFileSync(
        tempConfigPath,
        '[2]\n' +
          `type = ${SectionTypes.GPHOTOS_CONFIG}\n` +
          'name = cli@gmail.com\n' +
          'read_write_token = cli_at\n' +
          'read_write_refresh_token = cli_rt\n' +
          'read_write_token_uri = https://oauth2.googleapis.com/token\n' +
          'read_write_client_id = cli_cid\n' +
          'read_write_client_secret = cli_csec\n' +
          'token_version = bad-int\n'
      );
      const config = await vaultStore.getGPhotosConfigById('2');
      expect(config.tokenVersion).toBe(0);
    });
  });

  describe('updateGPhotosConfig', () => {
    it('should update GPhotos config atomically using canonical read_write_* keys', async () => {
      const expiresAt = new Date('2026-12-26T06:00:00.000Z');
      const request: UpdateGPhotosConfigRequest = {
        id: '2',
        newCredentials: {
          token: 'new_access_token',
          refreshToken: 'new_refresh_token',
          tokenUri: 'https://new.oauth2.googleapis.com/token',
          clientId: 'new_client_id',
          clientSecret: 'new_client_secret',
          expiresAt
        }
      };

      await vaultStore.updateGPhotosConfig(request);

      const updatedConfigs = await vaultStore.getGPhotosConfigs();
      expect(updatedConfigs.length).toEqual(1);
      expect(updatedConfigs[0]).toEqual({
        id: '2',
        name: 'sam@gmail.com',
        credentials: request.newCredentials,
        tokenVersion: 1,
        lastFencingToken: 0,
        authStatus: 'ACTIVE'
      });

      const fileContent = fs.readFileSync(tempConfigPath, 'utf-8');
      expect(fileContent).toEqual(
        '[1]\n' +
          'type=mongodb_config\n' +
          'name=bob@gmail.com\n' +
          'read_only_connection_string=localhost:8080\n' +
          '\n' +
          '[2]\n' +
          'type=gphotos_config\n' +
          'name=sam@gmail.com\n' +
          'read_write_token=new_access_token\n' +
          'read_write_refresh_token=new_refresh_token\n' +
          'read_write_token_uri=https://new.oauth2.googleapis.com/token\n' +
          'read_write_client_id=new_client_id\n' +
          'read_write_client_secret=new_client_secret\n' +
          `read_write_expires_at=${expiresAt.toISOString()}\n` +
          'token_version=1\n' +
          'auth_status=ACTIVE\n' +
          '\n' +
          '[3]\n' +
          'type=root_album\n' +
          'client_id=1\n' +
          'object_id=123\n' +
          '\n' +
          '[4]\n' +
          'type=invalid-section\n'
      );
    });

    it('should throw an error for non-existent config', async () => {
      const request: UpdateGPhotosConfigRequest = {
        id: 'non-existent',
        newCredentials: {
          token: 'new_token',
          refreshToken: 'new_refresh_token',
          tokenUri: 'https://new.oauth2.googleapis.com/token',
          clientId: 'new_client_id',
          clientSecret: 'new_client_secret'
        }
      };

      await expect(vaultStore.updateGPhotosConfig(request)).rejects.toThrow(
        'Cannot find config non-existent'
      );
    });

    it('should throw an error for non-GPhotos config', async () => {
      const request: UpdateGPhotosConfigRequest = {
        id: '1',
        newCredentials: {
          token: 'new_token',
          refreshToken: 'new_refresh_token',
          tokenUri: 'https://new.oauth2.googleapis.com/token',
          clientId: 'new_client_id',
          clientSecret: 'new_client_secret'
        }
      };

      await expect(vaultStore.updateGPhotosConfig(request)).rejects.toThrow(
        '1 is not a GPhotos config'
      );
    });

    it('should not update if newCredentials is not provided', async () => {
      await vaultStore.updateGPhotosConfig({ id: '2' });

      const updatedConfigs = await vaultStore.getGPhotosConfigs();
      expect(updatedConfigs[0].credentials.token).toEqual('test_access_token');
      expect(updatedConfigs[0].tokenVersion).toEqual(0);
    });
  });

  describe('commitRefreshedCredentials & markGPhotosReauthRequired', () => {
    it('commits fenced refresh, rejects stale version/fencingToken, and marks REAUTH_REQUIRED', async () => {
      const ok = await vaultStore.commitRefreshedCredentials({
        id: '2',
        expectedTokenVersion: 0,
        fencingToken: 3,
        newCredentials: {
          token: 'fresh_at',
          refreshToken: 'fresh_rt',
          tokenUri: 'https://oauth2.googleapis.com/token',
          clientId: 'test_client_id',
          clientSecret: 'test_client_secret'
        }
      });
      expect(ok).toBe(true);

      const after = await vaultStore.getGPhotosConfigById('2');
      expect(after.tokenVersion).toBe(1);
      expect(after.lastFencingToken).toBe(3);
      expect(after.credentials.token).toBe('fresh_at');
      expect(after.credentials.expiresAt).toBeUndefined();

      // Stale version rejected.
      expect(
        await vaultStore.commitRefreshedCredentials({
          id: '2',
          expectedTokenVersion: 0,
          fencingToken: 9,
          newCredentials: after.credentials
        })
      ).toBe(false);

      // Stale fencingToken rejected.
      expect(
        await vaultStore.commitRefreshedCredentials({
          id: '2',
          expectedTokenVersion: 1,
          fencingToken: 3,
          newCredentials: after.credentials
        })
      ).toBe(false);

      // markGPhotosReauthRequired ignores mismatched version and marks matching version.
      await vaultStore.markGPhotosReauthRequired({
        id: '2',
        expectedTokenVersion: 0
      });
      expect((await vaultStore.getGPhotosConfigById('2')).authStatus).toBe(
        'ACTIVE'
      );

      await vaultStore.markGPhotosReauthRequired({
        id: '2',
        expectedTokenVersion: 1
      });
      expect((await vaultStore.getGPhotosConfigById('2')).authStatus).toBe(
        'REAUTH_REQUIRED'
      );

      // Transient release error after atomic write does not fail the commit.
      const releaseSpy = jest
        .spyOn(DistributedLockFromFile.prototype, 'release')
        .mockRejectedValueOnce(new Error('transient release error'));
      await vaultStore.markGPhotosReauthRequired({
        id: '2',
        expectedTokenVersion: 1
      });
      releaseSpy.mockRestore();
      // Clean up the unreleased lock dir from the mocked release rejection.
      fs.rmSync(`${tempConfigPath}.ini_write.lock`, {
        recursive: true,
        force: true
      });
    });

    it('preserves unquoted MongoDB Atlas URIs with = and quotes values with ; or # safely', async () => {
      const atlasUri =
        'mongodb+srv://user:p%40ss@cluster0.mongodb.net/?retryWrites=true&w=majority';
      fs.writeFileSync(
        tempConfigPath,
        '[1]\n' +
          'type = mongodb_config\n' +
          'name = Atlas\n' +
          `read_only_connection_string = ${atlasUri}\n\n` +
          '[2]\n' +
          'type = gphotos_config\n' +
          'name = sam@gmail.com\n' +
          'read_write_token = old_at\n' +
          'read_write_refresh_token = old_rt\n' +
          'read_write_token_uri = https://oauth2.googleapis.com/token\n' +
          'read_write_client_id = cid\n' +
          'read_write_client_secret = sec;with#special\n'
      );

      await vaultStore.commitRefreshedCredentials({
        id: '2',
        expectedTokenVersion: 0,
        fencingToken: 1,
        newCredentials: {
          token: 'new_at==',
          refreshToken: '1//04new_rt',
          tokenUri: 'https://oauth2.googleapis.com/token',
          clientId: 'cid',
          clientSecret: 'sec;with#special'
        }
      });

      const raw = fs.readFileSync(tempConfigPath, 'utf-8');
      expect(raw).toContain(`read_only_connection_string=${atlasUri}\n`);
      expect(raw).not.toContain(`"${atlasUri}"`);
      expect(raw).toContain('read_write_token=new_at==\n');
      expect(raw).toContain('read_write_client_secret="sec;with#special"\n');

      const reloadedMongo = await vaultStore.getMongoDbConfigs();
      expect(reloadedMongo[0].connectionString).toBe(atlasUri);
      const reloadedGPhotos = await vaultStore.getGPhotosConfigById('2');
      expect(reloadedGPhotos.credentials.token).toBe('new_at==');
      expect(reloadedGPhotos.credentials.clientSecret).toBe('sec;with#special');
    });

    it('waits for ini_write lock and throws on timeout if lock is permanently held', async () => {
      const lockStore = new DistributedLockFromFile(tempConfigPath);
      const lease = await lockStore.tryAcquire({
        lockKey: 'ini_write',
        owner: 'other-proc',
        ttlSeconds: 30
      });
      expect(lease).not.toBeNull();

      // Release lock after 40ms so poll loop succeeds.
      setTimeout(() => {
        void lockStore.release({
          lockKey: 'ini_write',
          owner: 'other-proc',
          fencingToken: lease!.fencingToken
        });
      }, 40);

      await vaultStore.markGPhotosReauthRequired({
        id: '2',
        expectedTokenVersion: 0
      });
      expect((await vaultStore.getGPhotosConfigById('2')).authStatus).toBe(
        'REAUTH_REQUIRED'
      );

      // Simulate immediate timeout when tryAcquire always returns null.
      const spy = jest
        .spyOn(DistributedLockFromFile.prototype, 'tryAcquire')
        .mockResolvedValue(null);
      const nowSpy = jest
        .spyOn(Date, 'now')
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(20_000);
      await expect(
        vaultStore.markGPhotosReauthRequired({
          id: '2',
          expectedTokenVersion: 0
        })
      ).rejects.toThrow('Timed out waiting for INI write lock');
      spy.mockRestore();
      nowSpy.mockRestore();
    });
  });

  describe('getVectorStoreConfigs', () => {
    it('should return vector store configs for valid sections', async () => {
      const vectorConfigPath = path.join(tempDir, 'test-config-vector.ini');
      fs.writeFileSync(
        vectorConfigPath,
        '[vec1]\n' +
          `type = ${SectionTypes.MONGODB_VECTOR_STORE_CONFIG}\n` +
          'name = my_vector_store\n' +
          'read_only_connection_string = mongodb://localhost:27017\n'
      );

      const vectorVaultStore = new ConfigStoreFromFile(vectorConfigPath);
      const configs = await vectorVaultStore.getVectorStoreConfigs();

      expect(configs.length).toBe(1);
      expect(configs[0]).toEqual({
        id: 'vec1',
        name: 'my_vector_store',
        connectionString: 'mongodb://localhost:27017'
      });
    });

    it('should return an empty array if no vector store configs are present', async () => {
      const configs = await vaultStore.getVectorStoreConfigs();
      expect(configs).toEqual([]);
    });
  });

  describe('getRootAlbumId', () => {
    it('should return the root album ID', async () => {
      const rootAlbumId = await vaultStore.getRootAlbumId();

      expect(rootAlbumId).toEqual({
        clientId: '1',
        objectId: '123'
      });
    });

    it('should throw an error if root album is not found', async () => {
      const newConfigPath = path.join(tempDir, 'test-config-no-root.ini');
      fs.writeFileSync(newConfigPath, '[some_section]\ntype = other');

      const newVaultStore = new ConfigStoreFromFile(newConfigPath);

      await expect(newVaultStore.getRootAlbumId()).rejects.toThrow(
        'Cannot find root album'
      );
    });
  });
});
