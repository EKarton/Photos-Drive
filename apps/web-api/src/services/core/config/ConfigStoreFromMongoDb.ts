import {
  Filter,
  MongoClient,
  Document as MongoDBDocument,
  ObjectId,
  WithId
} from 'mongodb';
import { AlbumId } from '../albums/Albums';
import {
  CloudinaryConfig,
  CommitRefreshedCredentialsRequest,
  ConfigStore,
  GPhotosAuthStatus,
  GPhotosConfig,
  MarkGPhotosReauthRequiredRequest,
  MongoDbConfig,
  MongoDbVectorStoreConfig,
  UpdateGPhotosConfigRequest,
  VectorStoreConfig
} from './ConfigStore';

export const DatabaseName = 'photos_drive';

/** Possible collections in the database */
export enum DatabaseCollections {
  MONGODB_CONFIGS = 'mongodb_configs',
  GPHOTOS_CONFIGS = 'gphotos_configs',
  CLOUDINARY_CONFIGS = 'cloudinary_configs',
  ROOT_ALBUM = 'root_album',
  VECTOR_STORE_CONFIGS = 'vector_store_configs',
  DISTRIBUTED_LOCKS = 'distributed_locks'
}

export enum VECTOR_STORE_TYPES {
  MONGO_DB = 'mongodb-vector-store-type'
}

/** Implementation of {@code Vault} read from Mongo Db. */
export class ConfigStoreFromMongoDb implements ConfigStore {
  private _client: MongoClient;

  constructor(client: MongoClient) {
    this._client = client;
  }

  async getMongoDbConfigs(): Promise<MongoDbConfig[]> {
    const docs = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.MONGODB_CONFIGS)
      .find()
      .toArray();

    return docs.map((doc) => ({
      id: doc['_id'].toString(),
      name: doc['name'],
      connectionString: doc['read_only_connection_string']
    }));
  }

  async getGPhotosConfigs(): Promise<GPhotosConfig[]> {
    const docs = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .find()
      .toArray();

    return docs.map((doc) => this.convertDocToGPhotosConfig(doc));
  }

  async getCloudinaryConfigs(): Promise<CloudinaryConfig[]> {
    const docs = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.CLOUDINARY_CONFIGS)
      .find()
      .toArray();

    return docs.map((doc) => ({
      id: doc['_id'].toString(),
      name: doc['name'],
      cloudName: doc['cloud_name'],
      apiKey: doc['api_key'],
      apiSecret: doc['api_secret'],
      reservedCredits:
        typeof doc['reserved_credits'] === 'number'
          ? doc['reserved_credits']
          : 5
    }));
  }

  async getGPhotosConfigById(id: string): Promise<GPhotosConfig> {
    const doc = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .findOne({ _id: new ObjectId(id) });

    if (doc === null) {
      throw new Error(`Could not find ${id} in config`);
    }

    return this.convertDocToGPhotosConfig(doc);
  }

  async updateGPhotosConfig(
    request: UpdateGPhotosConfigRequest
  ): Promise<void> {
    const filter = { _id: new ObjectId(request.id) };
    const setFields: Record<string, unknown> = {};
    const update: Record<string, unknown> = { $set: setFields };

    if (request.newCredentials) {
      const credsDoc: Record<string, unknown> = {
        token: request.newCredentials.token,
        token_uri: request.newCredentials.tokenUri,
        refresh_token: request.newCredentials.refreshToken,
        client_id: request.newCredentials.clientId,
        client_secret: request.newCredentials.clientSecret
      };
      if (request.newCredentials.expiresAt) {
        credsDoc['expires_at'] = request.newCredentials.expiresAt;
      }
      setFields['read_write_credentials'] = credsDoc;
      setFields['auth_status'] = 'ACTIVE';
      update['$inc'] = { token_version: 1 };
    }

    const result = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .updateOne(filter, update);

    if (result.matchedCount !== 1) {
      throw new Error(`Could not find ${request.id} in config`);
    }
  }

  async commitRefreshedCredentials(
    request: CommitRefreshedCredentialsRequest
  ): Promise<boolean> {
    const versionFilter = this.buildVersionFilter(request.expectedTokenVersion);
    const fencingFilter: Filter<MongoDBDocument> = {
      $or: [
        { last_fencing_token: { $lt: request.fencingToken } },
        { last_fencing_token: { $exists: false } }
      ]
    };

    const setFields: Record<string, unknown> = {
      'read_write_credentials.token': request.newCredentials.token,
      'read_write_credentials.refresh_token':
        request.newCredentials.refreshToken,
      'read_write_credentials.token_uri': request.newCredentials.tokenUri,
      'read_write_credentials.client_id': request.newCredentials.clientId,
      'read_write_credentials.client_secret':
        request.newCredentials.clientSecret,
      last_fencing_token: request.fencingToken,
      auth_status: 'ACTIVE'
    };

    const update: Record<string, unknown> = {
      $set: setFields,
      $inc: { token_version: 1 }
    };

    if (request.newCredentials.expiresAt) {
      setFields['read_write_credentials.expires_at'] =
        request.newCredentials.expiresAt;
    } else {
      update['$unset'] = { 'read_write_credentials.expires_at': '' };
    }

    const result = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .updateOne(
        {
          _id: new ObjectId(request.id),
          $and: [versionFilter, fencingFilter]
        },
        update
      );

    return result.modifiedCount === 1;
  }

  async markGPhotosReauthRequired(
    request: MarkGPhotosReauthRequiredRequest
  ): Promise<void> {
    const versionFilter = this.buildVersionFilter(request.expectedTokenVersion);
    await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.GPHOTOS_CONFIGS)
      .updateOne(
        {
          _id: new ObjectId(request.id),
          ...versionFilter
        },
        {
          $set: { auth_status: 'REAUTH_REQUIRED' }
        }
      );
  }

  async getRootAlbumId(): Promise<AlbumId> {
    const doc = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.ROOT_ALBUM)
      .findOne();

    if (doc === null) {
      throw new Error('No root album found!');
    }

    return {
      clientId: (doc['client_id'] as ObjectId).toString(),
      objectId: (doc['object_id'] as ObjectId).toString()
    };
  }

  async getVectorStoreConfigs(): Promise<VectorStoreConfig[]> {
    const docs = await this._client
      .db(DatabaseName)
      .collection(DatabaseCollections.VECTOR_STORE_CONFIGS)
      .find()
      .toArray();

    const configs: VectorStoreConfig[] = [];
    for (const doc of docs) {
      if (doc['type'] === VECTOR_STORE_TYPES.MONGO_DB) {
        configs.push(this.convertDocToMongoDbVectorStoreConfig(doc));
      }
    }
    return configs;
  }

  private buildVersionFilter(
    expectedTokenVersion: number
  ): Filter<MongoDBDocument> {
    if (expectedTokenVersion === 0) {
      return {
        $or: [{ token_version: 0 }, { token_version: { $exists: false } }]
      };
    }
    return { token_version: expectedTokenVersion };
  }

  private convertDocToGPhotosConfig(
    doc: WithId<MongoDBDocument>
  ): GPhotosConfig {
    const rawCreds = doc['read_write_credentials'];
    const rawExpiresAt = rawCreds['expires_at'];
    const authStatus: GPhotosAuthStatus =
      doc['auth_status'] === 'REAUTH_REQUIRED' ? 'REAUTH_REQUIRED' : 'ACTIVE';

    return {
      id: doc['_id'].toString(),
      name: doc['name'],
      credentials: {
        token: rawCreds['token'],
        refreshToken: rawCreds['refresh_token'],
        tokenUri: rawCreds['token_uri'],
        clientId: rawCreds['client_id'],
        clientSecret: rawCreds['client_secret'],
        ...(rawExpiresAt ? { expiresAt: new Date(rawExpiresAt) } : {})
      },
      tokenVersion:
        typeof doc['token_version'] === 'number' ? doc['token_version'] : 0,
      lastFencingToken:
        typeof doc['last_fencing_token'] === 'number'
          ? doc['last_fencing_token']
          : 0,
      authStatus
    };
  }

  private convertDocToMongoDbVectorStoreConfig(
    doc: WithId<MongoDBDocument>
  ): MongoDbVectorStoreConfig {
    return {
      id: doc['_id'].toString(),
      name: doc['name'],
      connectionString: doc['read_only_connection_string']
    };
  }
}
