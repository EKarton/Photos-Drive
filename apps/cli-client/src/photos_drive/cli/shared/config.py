from pymongo import MongoClient

from photos_drive.shared.core.config.config import Config
from photos_drive.shared.core.config.config_from_file import (
    ConfigFromFile,
)
from photos_drive.shared.core.config.config_from_mongodb import (
    ConfigFromMongoDb,
)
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


def build_config_from_options(
    config_file: str | None, config_mongodb: str | None
) -> Config:
    '''
    Builds the config from cmd arg options

    Args:
        config_file (str): Path to the config file.
        config_mongodb (str): Connection string to the MongoDB that contains the config.

    Returns:
        Config: The config.
    '''
    if config_file:
        return ConfigFromFile(config_file)
    elif config_mongodb:
        return ConfigFromMongoDb(MongoClient(config_mongodb))
    else:
        raise ValueError('Unknown arg type')


def build_lock_store_from_config(config: Config) -> DistributedLockStore:
    '''
    Builds a matching DistributedLockStore from an already-constructed Config,
    reusing the underlying MongoClient when backed by MongoDB.
    '''
    if isinstance(config, ConfigFromMongoDb):
        return DistributedLockFromMongoDb(config.get_mongodb_client())
    if isinstance(config, ConfigFromFile):
        return DistributedLockFromFile(config.get_config_file_path())
    return InMemoryDistributedLockStore()


def build_lock_store_from_options(
    config_file: str | None, config_mongodb: str | None
) -> DistributedLockStore:
    '''
    Builds a DistributedLockStore directly from CLI config options.
    '''
    if config_file:
        return DistributedLockFromFile(config_file)
    elif config_mongodb:
        return DistributedLockFromMongoDb(MongoClient(config_mongodb))
    else:
        raise ValueError('Unknown arg type')
