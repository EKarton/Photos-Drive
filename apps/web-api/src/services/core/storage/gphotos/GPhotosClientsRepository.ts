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
   * All token refreshes are coordinated across workers/processes via
   * {@code TokenRefreshCoordinator}.
   *
   * @param vault The config store.
   * @param lockStore Distributed lock store for cross-process coordination.
   * @param coordinatorOptions Optional tuning overrides for TokenRefreshCoordinator.
   * @returns An instance of {@code GPhotosClientsRepository}.
   */
  static async buildFromVault(
    vault: ConfigStore,
    lockStore: DistributedLockStore,
    coordinatorOptions?: TokenRefreshCoordinatorOptions
  ): Promise<GPhotosClientsRepository> {
    const repo = new GPhotosClientsRepository();
    const coordinator = new TokenRefreshCoordinator(
      vault,
      lockStore,
      coordinatorOptions
    );

    const configs = await vault.getGPhotosConfigs();
    configs.forEach((config) => {
      const gPhotosClient = new GPhotosClient(config.name, config.credentials, {
        tokenVersion: config.tokenVersion ?? 0,
        coordinatedRefresh: (failedVersion, doOAuthRefresh) =>
          coordinator.ensureFreshCredentials(
            config.id,
            failedVersion,
            doOAuthRefresh
          )
      });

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
}

/** Represents an error for when no GPhotosClient is found. */
export class NoGPhotosClientFoundError extends Error {
  constructor(id: string) {
    super(`No google photos client found with id ${id}`);
  }
}
