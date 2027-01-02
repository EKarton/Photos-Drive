import { MongoClient, ServerApiVersion } from 'mongodb';
import { ConfigStore } from '../config/ConfigStore';

/** Default maximum number of connections per MongoDB shard client pool. */
export const DEFAULT_MAX_POOL_SIZE = 10;

/** Default idle connection timeout (ms) before closing unused sockets. */
export const DEFAULT_MAX_IDLE_TIME_MS = 60_000;

/** Represents a repository of all MongoDB clients. */
export interface MongoDbClientsStore {
  /**
   * Returns a list of MongoDB clients with their IDs.
   * @returns A list of tuples, where each tuple contains the ID and the MongoDB client.
   */
  listClients(): [string, MongoClient][];
}

/** Implementation class of {@code MongoDbClientsRepository} */
export class MongoDbClientsStoreImpl implements MongoDbClientsStore {
  private idToClient = new Map<string, MongoClient>();

  static async buildFromVault(
    vault: ConfigStore
  ): Promise<MongoDbClientsStoreImpl> {
    const repo = new MongoDbClientsStoreImpl();

    const configs = await vault.getMongoDbConfigs();
    const clients: MongoClient[] = [];
    configs.forEach((config) => {
      const mongodbClient = new MongoClient(config.connectionString, {
        serverApi: ServerApiVersion.v1,
        maxPoolSize: DEFAULT_MAX_POOL_SIZE,
        maxIdleTimeMS: DEFAULT_MAX_IDLE_TIME_MS
      });

      repo.idToClient.set(config.id, mongodbClient);
      clients.push(mongodbClient);
    });

    await Promise.all(clients.map((client) => client.connect()));

    return repo;
  }

  listClients(): [string, MongoClient][] {
    const results: [string, MongoClient][] = [];

    for (const [id, client] of this.idToClient) {
      results.push([id, client]);
    }

    return results;
  }
}

/** A class that represents when no MongoDB client could be found. */
export class MongoDbClientNotFoundError extends Error {
  constructor(id: string) {
    super(`Cannot find MongoDB client with id ${id}`);
    this.name = 'MongoDbClientNotFoundError';
  }
}
