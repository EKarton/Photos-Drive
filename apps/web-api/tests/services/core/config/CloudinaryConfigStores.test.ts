/* eslint-disable security/detect-non-literal-fs-filename */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ConfigStoreFromFile } from '../../../../src/services/core/config/ConfigStoreFromFile';
import {
  ConfigStoreFromMongoDb,
  DatabaseCollections,
  DatabaseName
} from '../../../../src/services/core/config/ConfigStoreFromMongoDb';

describe('Cloudinary ConfigStore implementations', () => {
  let mongoServer: MongoMemoryServer;
  let mongoClient: MongoClient;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    mongoClient = await MongoClient.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    await mongoClient.close();
    await mongoServer.stop();
  });

  it('ConfigStoreFromMongoDb reads cloudinary_configs with default and explicit reservedCredits', async () => {
    const id1 = new ObjectId();
    const id2 = new ObjectId();
    const coll = mongoClient
      .db(DatabaseName)
      .collection(DatabaseCollections.CLOUDINARY_CONFIGS);
    await coll.deleteMany({});
    await coll.insertMany([
      {
        _id: id1,
        name: 'Primary Cloudinary',
        cloud_name: 'cloud_1',
        api_key: 'key_1',
        api_secret: 'secret_1',
        reserved_credits: 6.5
      },
      {
        _id: id2,
        name: 'Legacy Cloudinary',
        cloud_name: 'cloud_2',
        api_key: 'key_2',
        api_secret: 'secret_2'
      }
    ]);

    const store = new ConfigStoreFromMongoDb(mongoClient);
    const configs = await store.getCloudinaryConfigs();

    expect(configs).toEqual([
      {
        id: id1.toString(),
        name: 'Primary Cloudinary',
        cloudName: 'cloud_1',
        apiKey: 'key_1',
        apiSecret: 'secret_1',
        reservedCredits: 6.5
      },
      {
        id: id2.toString(),
        name: 'Legacy Cloudinary',
        cloudName: 'cloud_2',
        apiKey: 'key_2',
        apiSecret: 'secret_2',
        reservedCredits: 5
      }
    ]);
  });

  it('ConfigStoreFromFile reads cloudinary_config sections with fallback reserved_credits', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-cld-cfg-'));
    const iniPath = path.join(tmpDir, 'config.ini');
    try {
      fs.writeFileSync(
        iniPath,
        [
          '[507f1f77bcf86cd799439011]',
          'type=gphotos_config',
          'name=GP',
          'read_write_token=t',
          'read_write_refresh_token=r',
          'read_write_token_uri=u',
          'read_write_client_id=c',
          'read_write_client_secret=s',
          '',
          '[507f1f77bcf86cd799439012]',
          'type=cloudinary_config',
          'name=Cloud One',
          'cloud_name=cloud_one',
          'api_key=k1',
          'api_secret=s1',
          'reserved_credits=4.5',
          '',
          '[507f1f77bcf86cd799439013]',
          'type=cloudinary_config',
          'name=Cloud Two',
          'cloud_name=cloud_two',
          'api_key=k2',
          'api_secret=s2',
          'reserved_credits=not_a_number',
          '',
          '[507f1f77bcf86cd799439014]',
          'type=cloudinary_config',
          'name=Cloud Three',
          'cloud_name=cloud_three',
          'api_key=k3',
          'api_secret=s3',
          ''
        ].join('\n'),
        'utf-8'
      );

      const store = new ConfigStoreFromFile(iniPath);
      const configs = await store.getCloudinaryConfigs();

      expect(configs).toEqual([
        {
          id: '507f1f77bcf86cd799439012',
          name: 'Cloud One',
          cloudName: 'cloud_one',
          apiKey: 'k1',
          apiSecret: 's1',
          reservedCredits: 4.5
        },
        {
          id: '507f1f77bcf86cd799439013',
          name: 'Cloud Two',
          cloudName: 'cloud_two',
          apiKey: 'k2',
          apiSecret: 's2',
          reservedCredits: 5
        },
        {
          id: '507f1f77bcf86cd799439014',
          name: 'Cloud Three',
          cloudName: 'cloud_three',
          apiKey: 'k3',
          apiSecret: 's3',
          reservedCredits: 5
        }
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
