import logging

import typer
from typing_extensions import Annotated

from photos_drive.cli.shared.config import (
    build_config_from_options,
    build_lock_store_from_config,
)
from photos_drive.cli.shared.inputs import (
    prompt_user_for_yes_no_answer,
)
from photos_drive.cli.shared.logging import setup_logging
from photos_drive.cli.shared.typer import (
    createMutuallyExclusiveGroup,
)
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.locks.cli_write_lock import acquire_cli_write_lock
from photos_drive.shared.core.storage.cloudinary.clients_repository import (
    CloudinaryClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.repository.union import (
    create_union_storage_repository_from_clients,
)

logger = logging.getLogger(__name__)

app = typer.Typer()
config_exclusivity_callback = createMutuallyExclusiveGroup(2)


@app.command()
def teardown(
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
        "Called teardown handler with args:\n"
        + f" config_file: {config_file}\n"
        + f" config_mongodb={config_mongodb}\n"
        + f" verbose={verbose}"
    )

    if not prompt_user_for_yes_no_answer(
        "Do you want to delete everything this tool has ever created? (Y/N): "
    ):
        return

    config = build_config_from_options(config_file, config_mongodb)
    lock_store = build_lock_store_from_config(config)
    with acquire_cli_write_lock(lock_store, "teardown"):
        mongodb_clients_repo = MongoDBClientsRepository.build_from_config(config)
        gphotos_clients_repo = GPhotosClientsRepository.build_from_config(config)
        cloudinary_clients_repo = CloudinaryClientsRepository.build_from_config(config)
        storage_repo = create_union_storage_repository_from_clients(
            gphotos_clients_repo, cloudinary_clients_repo
        )
        root_album_id = config.get_root_album_id()

        # Delete all albums from DB except for the root album
        for id, client in mongodb_clients_repo.get_all_clients():
            if root_album_id.client_id == id:
                client["photos_drive"]["albums"].delete_many(
                    {"_id": {"$ne": root_album_id.object_id}}
                )
            else:
                client["photos_drive"]["albums"].delete_many({})

        # Delete all media items from the DB
        for _, client in mongodb_clients_repo.get_all_clients():
            client["photos_drive"]["media_items"].delete_many({})

        # Remove or trash all remote media items across every storage repository
        # (Google Photos moves to 'To delete'; Cloudinary permanently deletes)
        all_keys, trashed_keys = storage_repo.list_all_media_item_keys()
        keys_to_remove = list(all_keys - trashed_keys)
        if keys_to_remove:
            storage_repo.delete_or_trash_media_items(keys_to_remove)
