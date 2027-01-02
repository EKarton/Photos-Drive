import { ConfigStore } from '../../config/ConfigStore';
import { CloudinaryClient } from './CloudinaryClient';

/** Stores all configured Cloudinary clients keyed by config ID. */
export class CloudinaryClientsRepository {
  private idToClient = new Map<string, CloudinaryClient>();

  static async buildFromVault(
    vault: ConfigStore
  ): Promise<CloudinaryClientsRepository> {
    const repo = new CloudinaryClientsRepository();
    const configs = await vault.getCloudinaryConfigs();
    configs.forEach((config) => {
      repo.addCloudinaryClient(
        config.id,
        new CloudinaryClient(
          config.name,
          config.cloudName,
          config.apiKey,
          config.apiSecret
        )
      );
    });
    return repo;
  }

  addCloudinaryClient(id: string, client: CloudinaryClient): void {
    this.idToClient.set(id, client);
  }

  hasCloudinaryClient(id: string): boolean {
    return this.idToClient.has(id);
  }

  getCloudinaryClientById(id: string): CloudinaryClient {
    const client = this.idToClient.get(id);
    if (!client) {
      throw new NoCloudinaryClientFoundError(id);
    }
    return client;
  }

  getCloudinaryClients(): [string, CloudinaryClient][] {
    return Array.from(this.idToClient.entries());
  }
}

/** Thrown when no CloudinaryClient exists for a requested client ID. */
export class NoCloudinaryClientFoundError extends Error {
  constructor(id: string) {
    super(`No cloudinary client found with id ${id}`);
  }
}
