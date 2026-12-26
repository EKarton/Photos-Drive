import logger from '../../../../utils/logger';
import { ConfigStore } from '../../config/ConfigStore';
import { DistributedLockStore } from '../../locks/DistributedLockStore';
import { GPhotosClient } from './GPhotosClient';
import {
  TokenRefreshCoordinator,
  TokenRefreshCoordinatorOptions
} from './TokenRefreshCoordinator';

/** Stores all of the GPhotoClients in the repository. */
export class GPhotosClientsRepository {
  private idToClient = new Map<string, GPhotosClient>();

  /**
   * Builds the {@code GPhotosClientsRepository} from a config store.
   * When {@code lockStore} is provided, all token refreshes are coordinated
   * across workers/processes via {@code TokenRefreshCoordinator}.
   *
   * @param vault The config store.
   * @param lockStore Optional distributed lock store for cross-process coordination.
   * @param coordinatorOptions Optional tuning overrides for TokenRefreshCoordinator.
   * @returns An instance of {@code GPhotosClientsRepository}.
   */
  static async buildFromVault(
    vault: ConfigStore,
    lockStore?: DistributedLockStore,
    coordinatorOptions?: TokenRefreshCoordinatorOptions
  ): Promise<GPhotosClientsRepository> {
    const repo = new GPhotosClientsRepository();
    const coordinator = lockStore
      ? new TokenRefreshCoordinator(vault, lockStore, coordinatorOptions)
      : undefined;

    const configs = await vault.getGPhotosConfigs();
    configs.forEach((config) => {
      const gPhotosClient = new GPhotosClient(config.name, config.credentials, {
        tokenVersion: config.tokenVersion ?? 0,
        ...(coordinator
          ? {
              coordinatedRefresh: (failedVersion, doOAuthRefresh) =>
                coordinator.ensureFreshCredentials(
                  config.id,
                  failedVersion,
                  doOAuthRefresh
                )
            }
          : {})
      });

      if (!coordinator) {
        gPhotosClient.setRefreshCredentialsListener({
          beforeRefresh: () => Promise.resolve(),
          afterRefresh: async (err?: Error) => {
            if (!err) {
              await vault.updateGPhotosConfig({
                id: config.id,
                newCredentials: gPhotosClient.getCredentials()
              });
            } else {
              logger.error(`Failed to update gphotos config ${err}`);
              throw err;
            }
          }
        });
      }

      repo.idToClient.set(config.id, gPhotosClient);
    });

    return repo;
  }

  /**
   * Gets the {@code GPhotosClient} by its id.
   * @param id The ID of the GPhotosClient
   * @throws {@code NoGPhotosClientFoundError} if no client is found with that id.
   * @returns {@code GPhotosClient} the client.
   */
  getGPhotosClientById(id: string): GPhotosClient {
    if (!this.idToClient.has(id)) {
      throw new NoGPhotosClientFoundError(id);
    }

    return this.idToClient.get(id)!;
  }

  /**
   * Returns all GPhotoClients with their IDs.
   * @returns a list of all GPhotoClients with their IDs.
   */
  getGPhotosClients(): [string, GPhotosClient][] {
    const results: [string, GPhotosClient][] = [];

    for (const [id, client] of this.idToClient) {
      results.push([id, client]);
    }

    return results;
  }
}

/** Represents an error for when no GPhotosClient is found. */
export class NoGPhotosClientFoundError extends Error {
  constructor(id: string) {
    super(`No google photos client found with id ${id}`);
  }
}
