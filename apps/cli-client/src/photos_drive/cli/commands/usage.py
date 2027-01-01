import logging

from prettytable import PrettyTable
from pymongo import MongoClient
import typer
from typing_extensions import Annotated

from photos_drive.clean.clean_system import TRASH_ALBUM_TITLE
from photos_drive.cli.shared.config import build_config_from_options
from photos_drive.cli.shared.logging import setup_logging
from photos_drive.cli.shared.typer import (
    createMutuallyExclusiveGroup,
)
from photos_drive.shared.core.config.config import Config
from photos_drive.shared.core.storage.cloudinary.clients_repository import (
    CloudinaryClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.features.llm.vector_stores import vector_store_builder
from photos_drive.shared.utils.mongodb.get_free_space import get_free_space

logger = logging.getLogger(__name__)

app = typer.Typer()
config_exclusivity_callback = createMutuallyExclusiveGroup(2)


@app.command()
def usage(
    config_file: Annotated[
        str | None,
        typer.Option(
            "--config-file",
            help="Path to config file",
            callback=config_exclusivity_callback,
        ),
    ] = None,
    config_mongodb: Annotated[
        str | None,
        typer.Option(
            "--config-mongodb",
            help="Connection string to a MongoDB account that has the configs",
            is_eager=False,
            callback=config_exclusivity_callback,
        ),
    ] = None,
    verbose: Annotated[
        bool,
        typer.Option(
            "--verbose",
            help="Whether to show all logging debug statements or not",
        ),
    ] = False,
):
    setup_logging(verbose)

    logger.debug(
        "Called usage handler with args:\n"
        + f" config_file: {config_file}\n"
        + f" config_mongodb={config_mongodb}\n"
        + f" verbose={verbose}"
    )

    config = build_config_from_options(config_file, config_mongodb)
    print(__get_mongodb_accounts_table(config))
    print("")

    print(__get_vector_store_accounts_table(config))
    print("")

    gphotos_repo = GPhotosClientsRepository.build_from_config(config)
    print(__get_gphoto_clients_table(gphotos_repo))

    cloudinary_repo = CloudinaryClientsRepository.build_from_config(config)
    if cloudinary_repo.get_all_clients():
        print("")
        print(__get_cloudinary_clients_table(cloudinary_repo))


def __get_mongodb_accounts_table(config: Config) -> PrettyTable:
    table = PrettyTable(title="MongoDB accounts")
    table.field_names = [
        "ID",
        "Name",
        "Free space remaining",
        "Usage",
        "Number of objects",
    ]
    for mongodb_config in config.get_mongodb_configs():
        client: MongoClient = MongoClient(mongodb_config.read_write_connection_string)
        db = client["photos_drive"]
        db_stats = db.command({"dbStats": 1, 'freeStorage': 1})
        usage = db_stats["storageSize"]
        num_objects = db_stats['objects']
        free_space = get_free_space(client)

        table.add_row(
            [mongodb_config.id, mongodb_config.name, free_space, usage, num_objects]
        )

    # Left align the columns
    for col in table.align:
        table.align[col] = "l"

    return table


def __get_vector_store_accounts_table(config: Config) -> PrettyTable:
    vector_stores = [
        vector_store_builder.config_to_vector_store(vector_store_config)
        for vector_store_config in config.get_vector_store_configs()
    ]

    table = PrettyTable(title="VectorDB accounts")
    table.field_names = [
        "ID",
        "Name",
        "Free space remaining",
    ]
    for vector_store in vector_stores:
        table.add_row(
            [
                vector_store.get_store_id(),
                vector_store.get_store_name(),
                vector_store.get_available_space(),
            ]
        )

    # Left align the columns
    for col in table.align:
        table.align[col] = "l"

    return table


def __get_gphoto_clients_table(gphotos_repo: GPhotosClientsRepository) -> PrettyTable:
    table = PrettyTable(title="Google Photos clients")
    table.field_names = [
        "ID",
        "Name",
        "Used / limit (bytes)",
        "Trash album size (photo count)",
    ]

    for client_id, client in gphotos_repo.get_all_clients():
        usage, limit = '', ''

        try:
            storage_quota = client.get_storage_quota()
            usage = str(storage_quota.usage)
            limit = str(storage_quota.limit)

            trash_album = next(
                filter(
                    lambda x: x.title == TRASH_ALBUM_TITLE,
                    client.albums().list_albums(),
                ),
                None,
            )
            num_photos_in_trash_album = (
                str(trash_album.mediaItemsCount)
                if trash_album is not None and trash_album.mediaItemsCount is not None
                else '0'
            )
        except Exception as error:
            logger.error(f'Error occurred to get details of gphotos client {client_id}')
            logger.error(error)
            usage = 'ERROR'
            limit = 'ERROR'
            num_photos_in_trash_album = 'ERROR'

        table.add_row(
            [
                client_id,
                client.name(),
                f'{usage} / {limit}',
                num_photos_in_trash_album,
            ]
        )

    # Left align the columns except for usage and trash usage
    for col in table.align:
        table.align[col] = "l"

    table.align["Used / Limit (in bytes)"] = "r"
    table.align["Amount in trash (in bytes)"] = 'r'

    return table


def __get_cloudinary_clients_table(
    cloudinary_repo: CloudinaryClientsRepository,
) -> PrettyTable:
    table = PrettyTable(title="Cloudinary clients")
    table.field_names = [
        "ID",
        "Name",
        "Cloud Name",
        "Storage Used / Safe Limit (bytes)",
        "Credits Used / Limit",
    ]

    for client_id, client in cloudinary_repo.get_all_clients():
        storage_str, credits_str = '', ''
        try:
            usage = client.get_usage()
            quota = client.get_storage_quota()
            storage_str = f'{quota.usage} / {quota.limit}'
            credits_str = f'{usage.credits_usage:.2f} / {usage.credits_limit:.2f}'
        except Exception as error:
            logger.error(
                f'Error occurred to get details of cloudinary client {client_id}'
            )
            logger.error(error)
            storage_str = 'ERROR'
            credits_str = 'ERROR'

        table.add_row(
            [
                client_id,
                client.name(),
                client.cloud_name(),
                storage_str,
                credits_str,
            ]
        )

    for col in table.align:
        table.align[col] = "l"

    return table
