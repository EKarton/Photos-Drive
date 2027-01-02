import { MongoClient } from 'mongodb';
import { MongoDbClientsStore } from '../../src/services/core/databases/MongoDbClientsStore';

/** In-memory implementation of MongoDbClientsStore for testing. */
export class InMemoryMongoDbClientsRepository implements MongoDbClientsStore {
  private clients: Map<string, MongoClient>;

  constructor(initialClients?: [string, MongoClient][]) {
    this.clients = new Map(initialClients);
  }

  listClients(): [string, MongoClient][] {
    return Array.from(this.clients.entries());
  }
}
