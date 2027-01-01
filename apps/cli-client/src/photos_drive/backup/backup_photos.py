from collections import deque
from dataclasses import dataclass, field
import logging
import time
from typing import Dict, Optional, cast

from photos_drive.backup.processed_diffs import ProcessedDiff
from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.albums.albums import Album
from photos_drive.shared.core.albums.albums_pruner import AlbumsPruner
from photos_drive.shared.core.albums.repository.base import (
    AlbumsRepository,
)
from photos_drive.shared.core.config.config import Config
from photos_drive.shared.core.databases.transactions import (
    TransactionsContext,
    TransactionsManager,
)
from photos_drive.shared.core.media_items.media_item import MediaItem
from photos_drive.shared.core.media_items.repository.base import (
    CreateMediaItemRequest,
    FindMediaItemRequest,
    MediaItemsRepository,
)
from photos_drive.shared.core.storage.repository.base import (
    StorageRepository,
    StorageUploadRequest,
    UploadedStorageMediaItem,
)
from photos_drive.shared.features.llm.vector_stores.base_vector_store import (
    BaseVectorStore,
    CreateMediaItemEmbeddingRequest,
)
from photos_drive.shared.features.maps.repository.base import MapCellsRepository

logger = logging.getLogger(__name__)


@dataclass
class BackupResults:
    """
    Stores the results of the backup.

    Attributes:
        num_media_items_added (int): The number of media items added.
        num_media_items_deleted (int): The number of media items deleted.
        num_albums_created (int): The number of albums created.
        num_albums_deleted (int): The number of albums deleted.
        total_elapsed_time (float): The total elapsed time for a backup() to finish,
            in seconds.
    """

    num_media_items_added: int
    num_media_items_deleted: int
    num_albums_created: int
    num_albums_deleted: int
    total_elapsed_time: float


@dataclass
class DiffsTreeNode:
    album_name: str = ""
    child_nodes: list["DiffsTreeNode"] = field(default_factory=list)
    modifier_to_diffs: Dict[str, list[ProcessedDiff]] = field(default_factory=dict)
    album: Optional[Album] = None


class PhotosBackup:
    def __init__(
        self,
        config: Config,
        albums_repo: AlbumsRepository,
        media_items_repo: MediaItemsRepository,
        map_cells_repo: MapCellsRepository,
        vector_store: BaseVectorStore,
        storage_repo: StorageRepository,
        transactions_manager: TransactionsManager,
        parallelize_uploads: bool = False,
    ):
        self.__config = config
        self.__albums_repo = albums_repo
        self.__media_items_repo = media_items_repo
        self.__map_cells_repo = map_cells_repo
        self.__vector_store = vector_store
        self.__storage_repo = storage_repo
        self.__albums_pruner = AlbumsPruner(
            config.get_root_album_id(), albums_repo, media_items_repo
        )
        self.__transactions_manager = transactions_manager
        self.__parallelize_uploads = parallelize_uploads

        logger.debug(f"Parallelizing uploads: {parallelize_uploads}")

    def backup(self, diffs: list[ProcessedDiff]) -> BackupResults:
        """Backs up a list of media items based on a list of diffs.

        Args:
            diffs (list[ProcessedDiff]): A list of processed diffs.

        Returns:
            BackupResults: A set of results from the backup.
        """
        start_time = time.time()

        # Step 1: Upload all added diffs through the storage repository
        uploaded_diff_to_storage_item = self.__upload_added_diffs(diffs)
        logger.debug(
            f"Uploaded diffs to storage repository: {uploaded_diff_to_storage_item}"
        )

        # Step 2: Build a tree of albums with diffs on their edge nodes
        root_diffs_tree_node = self.__build_diffs_tree(diffs)
        logger.debug(f"Finished creating initial diff tree: {root_diffs_tree_node}")

        # Step 3: Create the missing photo albums in Mongo DB from the diffs tree
        # and attach the albums from database to the DiffTree
        total_num_albums_created = self.__build_missing_albums(root_diffs_tree_node)
        logger.debug(f"Finished building missing albums: {total_num_albums_created}")

        # Step 4: Go through the tree and modify album's media item ids list
        (
            add_diffs_to_media_item,
            total_media_items_to_delete,
            total_album_ids_to_prune,
        ) = self.__apply_diffs_tree(root_diffs_tree_node, uploaded_diff_to_storage_item)

        # Step 5: Delete the media items marked for deletion
        media_item_ids_to_delete = [
            media_item.id for media_item in total_media_items_to_delete
        ]
        self.__media_items_repo.delete_many_media_items(media_item_ids_to_delete)

        # Step 6: Delete albums with no child albums and no media items
        total_num_albums_deleted = 0
        for album_id in total_album_ids_to_prune:
            with TransactionsContext(self.__transactions_manager):
                logger.debug(f"Pruning {album_id}")
                total_num_albums_deleted += self.__albums_pruner.prune_album(album_id)

        # Step 7: Update map cells repository
        self.__map_cells_repo.remove_many_media_items(media_item_ids_to_delete)
        for media_item in add_diffs_to_media_item.values():
            if media_item.location:
                self.__map_cells_repo.add_media_item(media_item)

        # Step 8: Update vector store
        self.__vector_store.delete_media_item_embeddings_by_media_item_ids(
            media_item_ids_to_delete
        )
        create_media_item_embedding_requests = [
            CreateMediaItemEmbeddingRequest(
                embedding=add_diff.embedding,
                media_item_id=media_item.id,
                date_taken=add_diff.date_taken,
            )
            for add_diff, media_item in add_diffs_to_media_item.items()
        ]
        self.__vector_store.add_media_item_embeddings(
            create_media_item_embedding_requests
        )

        return BackupResults(
            num_media_items_added=len(add_diffs_to_media_item),
            num_media_items_deleted=len(total_media_items_to_delete),
            num_albums_created=total_num_albums_created,
            num_albums_deleted=total_num_albums_deleted,
            total_elapsed_time=time.time() - start_time,
        )

    def __upload_added_diffs(
        self, diffs: list[ProcessedDiff]
    ) -> dict[ProcessedDiff, UploadedStorageMediaItem]:
        add_diffs = [diff for diff in diffs if diff.modifier == "+"]
        upload_requests = [
            StorageUploadRequest(
                file_path=diff.file_path,
                file_name=diff.file_name,
                file_size=diff.file_size,
                mime_type=diff.mime_type,
            )
            for diff in add_diffs
        ]
        uploaded_items = self.__storage_repo.upload_media_items(
            upload_requests, parallelize=self.__parallelize_uploads
        )
        assert len(uploaded_items) == len(add_diffs)

        return {
            diff: uploaded_item
            for diff, uploaded_item in zip(add_diffs, uploaded_items)
        }

    def __build_diffs_tree(self, diffs: list[ProcessedDiff]) -> DiffsTreeNode:
        """
        Builds a diff tree from the album hierarchy in the list of diffs.

        Args:
            diffs (list[ProcessedDiff]): A list of diffs.

        Returns:
            DiffsTreeNode: The root of the diff tree.
        """
        root_diffs_tree_node = DiffsTreeNode()
        for diff in diffs:
            album_segments = [s for s in diff.album_name.split("/") if s]
            albums_queue = deque(album_segments)
            cur_diffs_tree_node = root_diffs_tree_node

            while len(albums_queue) > 0:
                cur_album = albums_queue.popleft()
                child_album_node = None
                for child_node in cur_diffs_tree_node.child_nodes:
                    if child_node.album_name == cur_album:
                        child_album_node = child_node
                        break

                if not child_album_node:
                    child_album_node = DiffsTreeNode(album_name=cur_album)
                    cur_diffs_tree_node.child_nodes.append(child_album_node)

                cur_diffs_tree_node = child_album_node

            if diff.modifier not in cur_diffs_tree_node.modifier_to_diffs:
                cur_diffs_tree_node.modifier_to_diffs[diff.modifier] = []

            cur_diffs_tree_node.modifier_to_diffs[diff.modifier].append(diff)

        return root_diffs_tree_node

    def __build_missing_albums(self, diff_tree: DiffsTreeNode) -> int:
        """
        Creates albums that are missing from the diff tree.

        Args:
            diff_tree (DiffsTreeNode): The root of the diff tree.

        Returns:
            int: The total number of new albums created.
        """
        num_albums_created = 0
        root_album_id = self.__config.get_root_album_id()
        root_album = self.__albums_repo.get_album_by_id(root_album_id)
        queue = deque([(diff_tree, root_album)])

        while len(queue) > 0:
            cur_diffs_tree_node, cur_album = queue.popleft()
            cur_diffs_tree_node.album = cur_album

            child_album_name_to_album: Dict[str, Album] = {}
            for child_album in self.__albums_repo.find_child_albums(cur_album.id):
                child_album_name_to_album[cast(str, child_album.name)] = child_album

            with TransactionsContext(self.__transactions_manager):
                for child_diff_node in cur_diffs_tree_node.child_nodes:
                    if child_diff_node.album_name not in child_album_name_to_album:
                        new_album = self.__albums_repo.create_album(
                            album_name=child_diff_node.album_name,
                            parent_album_id=cur_album.id,
                        )
                        num_albums_created += 1
                        child_album_name_to_album[child_diff_node.album_name] = (
                            new_album
                        )

                    child_album = child_album_name_to_album[child_diff_node.album_name]
                    queue.append((child_diff_node, child_album))

        return num_albums_created

    def __apply_diffs_tree(
        self,
        root_diffs_tree_node: DiffsTreeNode,
        uploaded_diff_to_storage_item: dict[ProcessedDiff, UploadedStorageMediaItem],
    ) -> tuple[Dict[ProcessedDiff, MediaItem], list[MediaItem], list[AlbumId]]:
        add_diffs_to_media_item: Dict[ProcessedDiff, MediaItem] = {}
        total_media_items_to_delete: list[MediaItem] = []
        total_album_ids_to_prune: list[AlbumId] = []

        queue = deque([root_diffs_tree_node])
        while len(queue) > 0:
            cur_diffs_tree_node = queue.popleft()
            cur_album = cast(Album, cur_diffs_tree_node.album)

            add_diffs = cur_diffs_tree_node.modifier_to_diffs.get("+", [])
            delete_diffs = cur_diffs_tree_node.modifier_to_diffs.get("-", [])
            num_media_items = self.__media_items_repo.get_num_media_items_in_album(
                cur_album.id
            )

            file_names_to_delete_set = {diff.file_name for diff in delete_diffs}
            for file_name in file_names_to_delete_set:
                for media_item in self.__media_items_repo.find_media_items(
                    FindMediaItemRequest(album_id=cur_album.id, file_name=file_name)
                ):
                    total_media_items_to_delete.append(media_item)
                    num_media_items -= 1

            for add_diff in add_diffs:
                uploaded_item = uploaded_diff_to_storage_item[add_diff]
                create_media_item_request = CreateMediaItemRequest(
                    file_name=add_diff.file_name,
                    file_hash=add_diff.file_hash,
                    location=add_diff.location,
                    gphotos_client_id=uploaded_item.storage_client_id,
                    gphotos_media_item_id=uploaded_item.storage_media_item_id,
                    album_id=cur_album.id,
                    width=add_diff.width,
                    height=add_diff.height,
                    date_taken=add_diff.date_taken,
                    embedding_id=None,
                    mime_type=add_diff.mime_type,
                )
                media_item = self.__media_items_repo.create_media_item(
                    create_media_item_request
                )
                add_diffs_to_media_item[add_diff] = media_item
                num_media_items += 1

            if (
                num_media_items == 0
                and self.__albums_repo.count_child_albums(cur_album.id) == 0
            ):
                total_album_ids_to_prune.append(cur_album.id)

            for child_diff_tree_node in cur_diffs_tree_node.child_nodes:
                queue.append(child_diff_tree_node)

        return (
            add_diffs_to_media_item,
            total_media_items_to_delete,
            total_album_ids_to_prune,
        )
