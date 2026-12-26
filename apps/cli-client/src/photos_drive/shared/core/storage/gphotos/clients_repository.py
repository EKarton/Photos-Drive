import logging
from typing import Dict, Optional

from bson.objectid import ObjectId
from google.auth.transport.requests import AuthorizedSession

from photos_drive.shared.core.config.config import Config
from photos_drive.shared.core.config.config_from_file import ConfigFromFile
from photos_drive.shared.core.config.config_from_mongodb import ConfigFromMongoDb
from photos_drive.shared.core.locks.distributed_lock import DistributedLockStore
from photos_drive.shared.core.locks.distributed_lock_from_file import (
    DistributedLockFromFile,
)
from photos_drive.shared.core.locks.distributed_lock_from_mongodb import (
    DistributedLockFromMongoDb,
)
from photos_drive.shared.core.locks.inmemory_distributed_lock import (
    InMemoryDistributedLockStore,
)
from photos_drive.shared.core.storage.gphotos.client import GPhotosClientV2
from photos_drive.shared.core.storage.gphotos.token_refresh_coordinator import (
    CoordinatedCredentials,
    TokenRefreshCoordinator,
)

logger = logging.getLogger(__name__)


def _create_default_lock_store(config_repo: Config) -> DistributedLockStore:
    if isinstance(config_repo, ConfigFromMongoDb):
        return DistributedLockFromMongoDb(config_repo.get_mongodb_client())
    if isinstance(config_repo, ConfigFromFile):
        return DistributedLockFromFile(config_repo.get_config_file_path())
    return InMemoryDistributedLockStore()


class GPhotosClientsRepository:
    def __init__(self) -> None:
        self.__id_to_client: Dict[ObjectId, GPhotosClientV2] = {}

    @staticmethod
    def build_from_config(
        config_repo: Config,
        lock_store: Optional[DistributedLockStore] = None,
    ) -> "GPhotosClientsRepository":
        """
        A factory method that builds the GPhotosClientsRepository from the Config.

        Args:
            config_repo (Config): The config repository.
            lock_store (Optional[DistributedLockStore]): Optional distributed lock
                store for coordinating OAuth2 refreshes across processes. When
                omitted, a matching store is derived from `config_repo`.

        Returns:
            GPhotosClientsRepository: An instance of the GPhotos clients repo.
        """
        gphotos_clients_repo = GPhotosClientsRepository()
        resolved_lock_store = (
            lock_store
            if lock_store is not None
            else _create_default_lock_store(config_repo)
        )
        coordinator = TokenRefreshCoordinator(
            config_repo=config_repo,
            lock_store=resolved_lock_store,
        )

        for gphotos_config in config_repo.get_gphotos_configs():
            coordinated_credentials = CoordinatedCredentials(
                account_id=gphotos_config.id,
                initial_config=gphotos_config,
                coordinator=coordinator,
            )

            gphotos_client = GPhotosClientV2(
                name=gphotos_config.name,
                session=AuthorizedSession(coordinated_credentials),
            )

            gphotos_clients_repo.add_gphotos_client(gphotos_config.id, gphotos_client)

        return gphotos_clients_repo

    def add_gphotos_client(self, id: ObjectId, client: GPhotosClientV2):
        """
        Adds a GPhotos client to the repository.

        Args:
            id (ObjectId): The ID of the client.
            client (GPhotosClientV2): The GPhotos client.

        Raises:
            ValueError: If ID already exists.
        """
        if id in self.__id_to_client:
            raise ValueError(f"GPhotos Client ID {str(id)} already exists")

        self.__id_to_client[id] = client

    def get_client_by_id(self, id: ObjectId) -> GPhotosClientV2:
        """
        Gets a Google Photos client from the repository.

        Args:
            id (ObjectId): The ID of the client.

        Raises:
            ValueError: If ID does not exist.
        """
        if id not in self.__id_to_client:
            raise ValueError(f"Cannot find Google Photos client {str(id)}")
        return self.__id_to_client[id]

    def get_all_clients(self) -> list[tuple[ObjectId, GPhotosClientV2]]:
        """
        Returns all Google Photos client from the repository.

        Returns:
            list[(ObjectId, GPhotosClientV2)]: A list of clients with their ids
        """
        return [(id, client) for id, client in self.__id_to_client.items()]
