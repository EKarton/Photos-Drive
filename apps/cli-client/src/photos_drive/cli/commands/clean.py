import logging

import typer
from typing_extensions import Annotated

from photos_drive.clean.clean_system import SystemCleaner
from photos_drive.cli.shared.config import (
    build_config_from_options,
    build_lock_store_from_config,
)
from photos_drive.cli.shared.inputs import prompt_user_for_yes_no_answer
from photos_drive.cli.shared.logging import setup_logging
from photos_drive.cli.shared.printer import pretty_print_items_to_delete
from photos_drive.cli.shared.typer import (
    createMutuallyExclusiveGroup,
)
from photos_drive.shared.core.albums.repository.union import (
    create_union_albums_repository_from_db_clients,
)
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.locks.cli_write_lock import acquire_cli_write_lock
from photos_drive.shared.core.media_items.repository.union import (
    create_union_media_items_repository_from_db_clients,
)
from photos_drive.shared.core.storage.cloudinary.clients_repository import (
    CloudinaryClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.repository.union import (
    create_union_storage_repository_from_clients,
)
from photos_drive.shared.features.llm.vector_stores import vector_store_builder
from photos_drive.shared.features.llm.vector_stores.distributed_vector_store import (
    DistributedVectorStore,
)
from photos_drive.shared.features.maps.repository.union import (
    create_union_map_cells_repository_from_db_clients,
)

logger = logging.getLogger(__name__)

app = typer.Typer()
config_exclusivity_callback = createMutuallyExclusiveGroup()


@app.command()
def clean(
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
        "Called clean handler with args:\n"
        + f" config_file: {config_file}\n"
        + f" config_mongodb={config_mongodb}\n"
        + f" verbose={verbose}"
    )

    # Set up the repos
    config = build_config_from_options(config_file, config_mongodb)
    lock_store = build_lock_store_from_config(config)
    with acquire_cli_write_lock(lock_store, "clean") as write_lock:
        mongodb_clients_repo = MongoDBClientsRepository.build_from_config(config)
        gphotos_clients_repo = GPhotosClientsRepository.build_from_config(config)
        cloudinary_clients_repo = CloudinaryClientsRepository.build_from_config(config)
        storage_repo = create_union_storage_repository_from_clients(
            gphotos_clients_repo, cloudinary_clients_repo
        )
        albums_repo = create_union_albums_repository_from_db_clients(
            mongodb_clients_repo
        )
        media_items_repo = create_union_media_items_repository_from_db_clients(
            mongodb_clients_repo
        )
        map_cells_repo = create_union_map_cells_repository_from_db_clients(
            mongodb_clients_repo
        )
        vector_store = DistributedVectorStore(
            [
                vector_store_builder.config_to_vector_store(vector_store_config)
                for vector_store_config in config.get_vector_store_configs()
            ]
        )

        # Clean up
        cleaner = SystemCleaner(
            config,
            albums_repo,
            media_items_repo,
            map_cells_repo,
            vector_store,
            storage_repo,
            mongodb_clients_repo,
        )
        items_to_delete = cleaner.find_item_to_delete()
        pretty_print_items_to_delete(items_to_delete)
        if not prompt_user_for_yes_no_answer("Is this correct? (Y/N): "):
            print("Operation cancelled.")
            return

        write_lock.ensure_still_held()

        cleanup_results = cleaner.delete_items(items_to_delete)

        typer.echo("Cleanup success!")
        typer.echo(
            f"Number of media items deleted: {cleanup_results.num_media_items_deleted}"
        )
        typer.echo(f"Number of albums deleted: {cleanup_results.num_albums_deleted}")
        typer.echo(
            "Number of map cell media items deleted: "
            + str(cleanup_results.num_map_cell_media_items_deleted)
        )
        typer.echo(
            "Number of vector embeddings deleted: "
            + str(cleanup_results.num_embeddings_deleted)
        )
        typer.echo(
            "Number of Google Photos items trashed: "
            + str(cleanup_results.num_gmedia_items_moved_to_trash)
        )
