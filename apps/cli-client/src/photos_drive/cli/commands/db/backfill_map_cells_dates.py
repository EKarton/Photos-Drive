import logging

from pymongo import UpdateMany
from tqdm import tqdm
import typer
from typing_extensions import Annotated

from photos_drive.cli.shared.config import build_config_from_options
from photos_drive.cli.shared.logging import setup_logging
from photos_drive.cli.shared.typer import (
    createMutuallyExclusiveGroup,
)
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.media_items.media_item_id import (
    media_item_id_to_string,
)
from photos_drive.shared.core.media_items.repository.mongodb import (
    MongoDBMediaItemsRepository,
)
from photos_drive.shared.core.media_items.repository.union import (
    UnionMediaItemsRepository,
)

logger = logging.getLogger(__name__)

app = typer.Typer()
config_exclusivity_callback = createMutuallyExclusiveGroup(2)

BATCH_SIZE = 500


def _flush_batch(
    clients_repo: MongoDBClientsRepository,
    operations: list[UpdateMany],
) -> int:
    if not operations:
        return 0

    modified_count = 0
    for _, client in clients_repo.get_all_clients():
        result = client["photos_drive"]["map_cells"].bulk_write(
            operations, ordered=False
        )
        modified_count += result.modified_count
    return modified_count


@app.command()
def backfill_map_cells_dates(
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
    rewrite: Annotated[
        bool,
        typer.Option(
            "--rewrite",
            help="Overwrite existing date_taken values on map_cells documents",
        ),
    ] = False,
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
        "Called db backfill-map-cells-dates handler with args:\n"
        + f" config_file: {config_file}\n"
        + f" config_mongodb={config_mongodb}\n"
        + f" rewrite={rewrite}\n"
        + f" verbose={verbose}"
    )

    config = build_config_from_options(config_file, config_mongodb)
    clients_repo = MongoDBClientsRepository.build_from_config(config)

    for _, client in clients_repo.get_all_clients():
        client["photos_drive"]["map_cells"].create_index(
            [("cell_id", 1), ("date_taken", 1), ("album_id", 1)]
        )

    media_items_repo = UnionMediaItemsRepository(
        [
            MongoDBMediaItemsRepository(client_id, client, clients_repo)
            for (client_id, client) in clients_repo.get_all_clients()
        ]
    )

    operations: list[UpdateMany] = []
    total_modified = 0
    total_media_items = 0

    with tqdm(desc="Backfilling map_cells date_taken") as pbar:
        for media_item in media_items_repo.get_all_media_items():
            if media_item.location is None:
                continue

            total_media_items += 1
            query: dict = {
                "media_item_id": media_item_id_to_string(media_item.id),
            }
            if not rewrite:
                query["date_taken"] = {"$exists": False}

            operations.append(
                UpdateMany(query, {"$set": {"date_taken": media_item.date_taken}})
            )
            pbar.update(1)

            if len(operations) >= BATCH_SIZE:
                total_modified += _flush_batch(clients_repo, operations)
                operations.clear()

    total_modified += _flush_batch(clients_repo, operations)
    print(
        f"Processed {total_media_items} geolocated media items; "
        f"updated {total_modified} map_cells documents."
    )
