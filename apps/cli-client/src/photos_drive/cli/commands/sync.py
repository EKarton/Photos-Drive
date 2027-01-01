import logging
import math
import os
import posixpath
from typing import Generator

import typer
from typing_extensions import Annotated

from photos_drive.backup.backup_photos import (
    BackupResults,
    PhotosBackup,
)
from photos_drive.backup.diffs import Diff
from photos_drive.backup.processed_diffs import (
    DiffsProcessor,
    ProcessedDiff,
)
from photos_drive.cli.shared.config import (
    build_config_from_options,
    build_lock_store_from_config,
)
from photos_drive.cli.shared.inputs import (
    prompt_user_for_yes_no_answer,
)
from photos_drive.cli.shared.logging import setup_logging
from photos_drive.cli.shared.printer import (
    pretty_print_diffs,
)
from photos_drive.cli.shared.typer import (
    createMutuallyExclusiveGroup,
)
from photos_drive.diff.get_diffs import DiffResults, FolderSyncDiff
from photos_drive.shared.core.albums.repository.union import (
    create_union_albums_repository_from_db_clients,
)
from photos_drive.shared.core.databases.mongodb import MongoDBClientsRepository
from photos_drive.shared.core.locks.cli_write_lock import (
    CliWriteLockHandle,
    acquire_cli_write_lock,
)
from photos_drive.shared.core.media_items.repository.union import (
    create_union_media_items_repository_from_db_clients,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.repository.union import (
    create_union_storage_repository_from_gphotos_clients,
)
from photos_drive.shared.features.llm.models.blip_image_captions import (
    BlipImageCaptions,
)
from photos_drive.shared.features.llm.models.open_clip_image_embeddings import (
    OpenCLIPImageEmbeddings,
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
config_exclusivity_callback = createMutuallyExclusiveGroup(2)


@app.command()
def sync(
    local_dir_path: str,
    remote_albums_path: str = '',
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
    parallelize_uploads: Annotated[
        bool,
        typer.Option(
            "--parallelize-uploads",
            help="Whether to parallelize uploads or not",
        ),
    ] = False,
    batch_size: Annotated[
        int,
        typer.Option(
            "--batch-size",
            help="The amount to batch the syncs",
        ),
    ] = 50,
):
    setup_logging(verbose)

    logger.debug(f"Current working directory: {os.getcwd()}")
    logger.debug(
        "Called sync handler with args:\n"
        + f" local_dir_path: {local_dir_path}\n"
        + f" remote_albums_path: {remote_albums_path}\n"
        + f" config_file: {config_file}\n"
        + f" config_mongodb={config_mongodb}\n"
        + f" verbose={verbose}\n"
        + f" parallelize_uploads={parallelize_uploads}"
    )

    config = build_config_from_options(config_file, config_mongodb)
    lock_store = build_lock_store_from_config(config)
    with acquire_cli_write_lock(lock_store, "sync") as write_lock:
        mongodb_clients_repo = MongoDBClientsRepository.build_from_config(config)
        albums_repo = create_union_albums_repository_from_db_clients(
            mongodb_clients_repo
        )
        media_items_repo = create_union_media_items_repository_from_db_clients(
            mongodb_clients_repo
        )
        diff_comparator = FolderSyncDiff(
            config=config,
            albums_repo=albums_repo,
            media_items_repo=media_items_repo,
        )
        diff_results = diff_comparator.get_diffs(local_dir_path, remote_albums_path)
        logger.debug(f'Diff results: {diff_results}')

        backup_diffs = __convert_diff_results_to_backup_diffs(
            diff_results, local_dir_path, remote_albums_path
        )
        if len(backup_diffs) == 0:
            print("No changes")
            return

        pretty_print_diffs(backup_diffs)
        if not prompt_user_for_yes_no_answer("Is this correct? (Y/N): "):
            print("Operation cancelled.")
            return

        write_lock.ensure_still_held()

        # Process the diffs
        diff_processor = DiffsProcessor(OpenCLIPImageEmbeddings(), BlipImageCaptions())
        processed_diffs = diff_processor.process_raw_diffs(backup_diffs)

        gphoto_clients_repo = GPhotosClientsRepository.build_from_config(config)
        storage_repo = create_union_storage_repository_from_gphotos_clients(
            gphoto_clients_repo
        )
        map_cells_repository = create_union_map_cells_repository_from_db_clients(
            mongodb_clients_repo
        )
        vector_store = DistributedVectorStore(
            [
                vector_store_builder.config_to_vector_store(vector_store_config)
                for vector_store_config in config.get_vector_store_configs()
            ]
        )

        backup_service = PhotosBackup(
            config,
            albums_repo,
            media_items_repo,
            map_cells_repository,
            vector_store,
            storage_repo,
            mongodb_clients_repo,
            parallelize_uploads,
        )

        backup_results = __backup_diffs_to_system(
            backup_service, processed_diffs, batch_size, write_lock
        )
        print("Sync complete.")
        print(f"Albums created: {backup_results.num_albums_created}")
        print(f"Albums deleted: {backup_results.num_albums_deleted}")
        print(f"Media items created: {backup_results.num_media_items_added}")
        print(f"Media items deleted: {backup_results.num_media_items_deleted}")
        print(f"Elapsed time: {backup_results.total_elapsed_time:.6f} seconds")


def __convert_diff_results_to_backup_diffs(
    diff_results: DiffResults,
    local_dir_path: str,
    remote_albums_path: str,
) -> list[Diff]:
    backup_diffs: list[Diff] = []

    for remote_file in diff_results.missing_remote_files_in_local:
        backup_diffs.append(
            Diff(
                modifier='-',
                file_path=remote_file.remote_relative_file_path,
                album_name=__get_remote_album_name_for_remote_file(
                    remote_file.remote_relative_file_path
                ),
            )
        )

    for local_file in diff_results.missing_local_files_in_remote:
        backup_diffs.append(
            Diff(
                modifier='+',
                file_path=local_file.local_relative_file_path,
                album_name=__get_remote_album_name_for_local_file(
                    local_file.local_relative_file_path,
                    local_dir_path,
                    remote_albums_path,
                ),
            )
        )

    return backup_diffs


def __get_remote_album_name_for_remote_file(remote_relative_file_path: str) -> str:
    return posixpath.dirname(remote_relative_file_path.lstrip('/'))


def __get_remote_album_name_for_local_file(
    local_file_path: str,
    local_dir_path: str,
    remote_albums_path: str,
) -> str:
    rel_dir = os.path.relpath(os.path.dirname(local_file_path), local_dir_path)
    rel_album = '' if rel_dir == '.' else rel_dir.replace(os.sep, '/')
    normalized_remote_albums_path = '/'.join(
        segment for segment in remote_albums_path.split('/') if segment
    )

    if normalized_remote_albums_path and rel_album:
        return f'{normalized_remote_albums_path}/{rel_album}'
    return normalized_remote_albums_path or rel_album


def __backup_diffs_to_system(
    backup_service: PhotosBackup,
    processed_diffs: list[ProcessedDiff],
    batch_size: int,
    write_lock: CliWriteLockHandle,
) -> BackupResults:
    overall_results = BackupResults(0, 0, 0, 0, 0)
    num_total_chunks = math.ceil(len(processed_diffs) / batch_size)
    num_chunks_completed = 0

    for batch in __chunked(processed_diffs, batch_size):
        try:
            write_lock.ensure_still_held()
            logger.info(f'Backing up chunk {num_chunks_completed} / {num_total_chunks}')
            batch_results = backup_service.backup(batch)

            logger.info(f'Backed up {num_chunks_completed} / {num_total_chunks} chunks')
            logger.debug(f"Batch results: {batch_results}")

            num_chunks_completed += 1
            overall_results = __merge_results(overall_results, batch_results)

        except BaseException as e:
            logger.error(f'Chunk failed: {num_chunks_completed} / {num_total_chunks}')
            logger.error(e)

            logger.info(f"Albums created: {overall_results.num_albums_created}")
            logger.info(f"Albums deleted: {overall_results.num_albums_deleted}")
            logger.info(f"Media items created: {overall_results.num_media_items_added}")
            logger.info(
                f"Media items deleted: {overall_results.num_media_items_deleted}"
            )
            logger.info(
                f"Elapsed time: {overall_results.total_elapsed_time:.6f} seconds"
            )

            print("Run photos_drive_cli clean to fix errors")
            raise e

    logger.debug(f"Backup results: {overall_results}")
    return overall_results


def __merge_results(result1: BackupResults, result2: BackupResults) -> BackupResults:
    return BackupResults(
        num_media_items_added=result1.num_media_items_added
        + result2.num_media_items_added,
        num_media_items_deleted=result1.num_media_items_deleted
        + result2.num_media_items_deleted,
        num_albums_created=result1.num_albums_created + result2.num_albums_created,
        num_albums_deleted=result1.num_albums_deleted + result2.num_albums_deleted,
        total_elapsed_time=result1.total_elapsed_time + result2.total_elapsed_time,
    )


def __chunked(lst: list, size: int) -> Generator[list, None, None]:
    for i in range(0, len(lst), size):
        yield lst[i : i + size]
