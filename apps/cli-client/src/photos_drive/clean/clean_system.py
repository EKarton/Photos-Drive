from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
import logging

from bson.objectid import ObjectId

from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.albums.albums import Album
from photos_drive.shared.core.albums.repository.base import AlbumsRepository
from photos_drive.shared.core.config.config import Config
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.media_items.media_item import MediaItem
from photos_drive.shared.core.media_items.media_item_id import MediaItemId
from photos_drive.shared.core.media_items.repository.base import (
    MediaItemsRepository,
)
from photos_drive.shared.core.storage.repository.base import (
    StorageMediaItemKey,
    StorageRepository,
)
from photos_drive.shared.core.storage.repository.gphotos import TRASH_ALBUM_TITLE
from photos_drive.shared.features.llm.vector_stores.base_vector_store import (
    BaseVectorStore,
    MediaItemEmbeddingId,
)
from photos_drive.shared.features.maps.repository.base import MapCellsRepository

logger = logging.getLogger(__name__)

__all__ = [
    "TRASH_ALBUM_TITLE",
    "GPhotosMediaItemKey",
    "ItemsToDelete",
    "CleanupResults",
    "SystemCleaner",
]


@dataclass(frozen=True)
class GPhotosMediaItemKey:
    """
    Represents the key of a media item in an external storage account.

    Attributes:
        client_id (ObjectId): The ID of the storage account that it is saved under.
        object_id (str): The object ID of the media item in the storage account.
    """

    client_id: ObjectId
    object_id: str


@dataclass(frozen=True)
class ItemsToDelete:
    album_ids_to_delete: set[AlbumId]
    media_item_ids_to_delete: set[MediaItemId]
    gphotos_media_item_ids_to_delete: set[GPhotosMediaItemKey]
    map_cell_media_item_ids_to_delete: set[MediaItemId] = field(default_factory=set)
    embedding_ids_to_delete: set[MediaItemEmbeddingId] = field(default_factory=set)


@dataclass(frozen=True)
class CleanupResults:
    """
    Stores the results of the cleanup.

    Attributes:
        num_media_items_deleted (int): The number of media items deleted.
        num_albums_deleted (int): The number of albums deleted.
        num_gmedia_items_moved_to_trash (int): The number of Google media items moved
            to trash.
        num_map_cell_media_items_deleted (int): The number of media items whose map
            cells were deleted.
        num_embeddings_deleted (int): The number of vector embeddings deleted.
    """

    num_media_items_deleted: int
    num_albums_deleted: int
    num_gmedia_items_moved_to_trash: int
    num_map_cell_media_items_deleted: int = 0
    num_embeddings_deleted: int = 0


class SystemCleaner:
    def __init__(
        self,
        config: Config,
        albums_repo: AlbumsRepository,
        media_items_repo: MediaItemsRepository,
        map_cells_repo: MapCellsRepository,
        vector_store: BaseVectorStore,
        storage_repo: StorageRepository,
        mongodb_clients_repo: MongoDBClientsRepository,
    ):
        self.__config = config
        self.__albums_repo = albums_repo
        self.__media_items_repo = media_items_repo
        self.__map_cells_repo = map_cells_repo
        self.__vector_store = vector_store
        self.__storage_repo = storage_repo
        self.__mongodb_clients_repo = mongodb_clients_repo

    def find_item_to_delete(self) -> ItemsToDelete:
        # Step 1: Fetch all independent store snapshots in parallel
        with ThreadPoolExecutor(max_workers=5) as executor:
            albums_future = executor.submit(self.__find_all_albums)
            media_items_future = executor.submit(self.__find_all_media_items)
            storage_items_future = executor.submit(self.__find_all_storage_media_items)
            map_cells_future = executor.submit(
                self.__map_cells_repo.get_all_media_item_ids
            )
            embeddings_future = executor.submit(
                self.__vector_store.get_all_embedding_media_item_ids
            )

            all_albums = albums_future.result()
            all_media_items = media_items_future.result()
            all_storage_media_item_ids, trashed_storage_media_item_ids = (
                storage_items_future.result()
            )
            all_map_cell_media_item_ids = map_cells_future.result()
            all_embedding_id_to_media_item_id = embeddings_future.result()

        all_album_ids = {album.id for album in all_albums}
        all_media_item_ids = {media_item.id for media_item in all_media_items}

        logger.info(f'Found {len(all_album_ids)} albums')
        logger.info(f'Found {len(all_media_item_ids)} media items')
        logger.info(
            f'Found {len(all_storage_media_item_ids)} remote storage media items '
            + f'({len(trashed_storage_media_item_ids)} already in trash)'
        )
        logger.info(
            f'Found map cells for {len(all_map_cell_media_item_ids)} media items'
        )
        logger.info(f'Found {len(all_embedding_id_to_media_item_id)} vector embeddings')

        # Step 2: Traverse the album tree in memory to determine what to keep
        album_ids_to_keep, media_items_to_keep, storage_media_item_ids_to_keep = (
            self.__find_content_to_keep(
                all_albums,
                all_media_items,
                all_storage_media_item_ids,
            )
        )
        media_item_ids_to_keep = set(media_items_to_keep.keys())
        geolocated_media_item_ids_to_keep = {
            media_item_id
            for media_item_id, media_item in media_items_to_keep.items()
            if media_item.location is not None
        }
        logger.info(
            f'Keeping {len(album_ids_to_keep)} albums, '
            + f'{len(media_item_ids_to_keep)} media items, and '
            + f'{len(storage_media_item_ids_to_keep)} remote storage media items'
        )

        # Step 3: Compute all items to delete
        album_ids_to_delete = all_album_ids - album_ids_to_keep
        media_item_ids_to_delete = all_media_item_ids - media_item_ids_to_keep
        storage_media_item_ids_to_delete = (
            all_storage_media_item_ids
            - storage_media_item_ids_to_keep
            - trashed_storage_media_item_ids
        )
        map_cell_media_item_ids_to_delete = (
            all_map_cell_media_item_ids - geolocated_media_item_ids_to_keep
        )
        embedding_ids_to_delete = self.__find_embedding_ids_to_delete(
            all_embedding_id_to_media_item_id,
            media_items_to_keep,
        )

        return ItemsToDelete(
            album_ids_to_delete=album_ids_to_delete,
            media_item_ids_to_delete=media_item_ids_to_delete,
            gphotos_media_item_ids_to_delete=storage_media_item_ids_to_delete,
            map_cell_media_item_ids_to_delete=map_cell_media_item_ids_to_delete,
            embedding_ids_to_delete=embedding_ids_to_delete,
        )

    def delete_items(self, items_to_delete: ItemsToDelete) -> CleanupResults:
        logger.info(f'Deleting {len(items_to_delete.album_ids_to_delete)} albums.')
        logger.info(
            f'Deleting {len(items_to_delete.media_item_ids_to_delete)} media items.'
        )
        logger.info(
            'Deleting map cells for '
            + f'{len(items_to_delete.map_cell_media_item_ids_to_delete)} media items.'
        )
        logger.info(
            f'Deleting {len(items_to_delete.embedding_ids_to_delete)} '
            + 'vector embeddings.'
        )
        logger.info(
            f'Trashing {len(items_to_delete.gphotos_media_item_ids_to_delete)} photos'
        )

        storage_keys_to_remove = [
            StorageMediaItemKey(key.client_id, key.object_id)
            for key in items_to_delete.gphotos_media_item_ids_to_delete
        ]

        # Execute independent deletions across collections and stores in parallel
        with ThreadPoolExecutor(max_workers=5) as executor:
            futures = [
                executor.submit(
                    self.__albums_repo.delete_many_albums,
                    list(items_to_delete.album_ids_to_delete),
                ),
                executor.submit(
                    self.__media_items_repo.delete_many_media_items,
                    list(items_to_delete.media_item_ids_to_delete),
                ),
                executor.submit(
                    self.__map_cells_repo.remove_many_media_items,
                    list(items_to_delete.map_cell_media_item_ids_to_delete),
                ),
                executor.submit(
                    self.__vector_store.delete_media_item_embeddings_by_ids,
                    list(items_to_delete.embedding_ids_to_delete),
                ),
                executor.submit(
                    self.__storage_repo.delete_or_trash_media_items,
                    storage_keys_to_remove,
                ),
            ]
            for future in as_completed(futures):
                future.result()

        return CleanupResults(
            num_media_items_deleted=len(items_to_delete.media_item_ids_to_delete),
            num_albums_deleted=len(items_to_delete.album_ids_to_delete),
            num_gmedia_items_moved_to_trash=len(
                items_to_delete.gphotos_media_item_ids_to_delete
            ),
            num_map_cell_media_items_deleted=len(
                items_to_delete.map_cell_media_item_ids_to_delete
            ),
            num_embeddings_deleted=len(items_to_delete.embedding_ids_to_delete),
        )

    def __find_all_albums(self) -> list[Album]:
        logger.info("Finding all albums")
        albums = self.__albums_repo.get_all_albums()

        logger.info("Finished finding all albums")
        return albums

    def __find_all_media_items(self) -> list[MediaItem]:
        logger.info("Finding all media items")
        media_items = self.__media_items_repo.get_all_media_items()

        logger.info("Finished finding all media items")
        return media_items

    def __find_all_storage_media_items(
        self,
    ) -> tuple[set[GPhotosMediaItemKey], set[GPhotosMediaItemKey]]:
        logger.info("Finding all remote storage media items")
        all_keys, trashed_keys = self.__storage_repo.list_all_media_item_keys()

        storage_item_ids = {
            GPhotosMediaItemKey(key.client_id, key.object_id) for key in all_keys
        }
        trashed_item_ids = {
            GPhotosMediaItemKey(key.client_id, key.object_id) for key in trashed_keys
        }
        logger.info("Finished finding all remote storage media items")

        return storage_item_ids, trashed_item_ids

    def __find_embedding_ids_to_delete(
        self,
        all_embedding_id_to_media_item_id: dict[MediaItemEmbeddingId, MediaItemId],
        media_items_to_keep: dict[MediaItemId, MediaItem],
    ) -> set[MediaItemEmbeddingId]:
        embedding_ids_by_media_item_id: dict[
            MediaItemId, list[MediaItemEmbeddingId]
        ] = defaultdict(list)
        for embedding_id, media_item_id in all_embedding_id_to_media_item_id.items():
            embedding_ids_by_media_item_id[media_item_id].append(embedding_id)

        embedding_ids_to_delete: set[MediaItemEmbeddingId] = set()
        for media_item_id, embedding_ids in embedding_ids_by_media_item_id.items():
            if media_item_id not in media_items_to_keep:
                embedding_ids_to_delete.update(embedding_ids)
            elif len(embedding_ids) > 1:
                preferred_embedding_id = media_items_to_keep[media_item_id].embedding_id
                if preferred_embedding_id in embedding_ids:
                    embedding_id_to_keep = preferred_embedding_id
                else:
                    embedding_id_to_keep = min(
                        embedding_ids,
                        key=lambda eid: (str(eid.vector_store_id), str(eid.object_id)),
                    )
                for embedding_id in embedding_ids:
                    if embedding_id != embedding_id_to_keep:
                        embedding_ids_to_delete.add(embedding_id)

        return embedding_ids_to_delete

    def __find_content_to_keep(
        self,
        all_albums: list[Album],
        all_media_items: list[MediaItem],
        all_storage_media_item_ids: set[GPhotosMediaItemKey],
    ) -> tuple[set[AlbumId], dict[MediaItemId, MediaItem], set[GPhotosMediaItemKey]]:
        logger.info(
            "Finding all album ids, media item ids, and remote storage item ids to keep"
        )

        root_album_id = self.__config.get_root_album_id()
        albums_by_id = {album.id: album for album in all_albums}
        if root_album_id not in albums_by_id:
            raise ValueError(f"Album {root_album_id} does not exist!")

        children_by_parent: dict[AlbumId, list[AlbumId]] = defaultdict(list)
        for album in all_albums:
            if album.parent_album_id is not None:
                children_by_parent[album.parent_album_id].append(album.id)

        media_items_by_album: dict[AlbumId, list[MediaItem]] = defaultdict(list)
        for media_item in all_media_items:
            media_items_by_album[media_item.album_id].append(media_item)

        visited_album_ids: set[AlbumId] = {root_album_id}
        tree_children: dict[AlbumId, list[AlbumId]] = defaultdict(list)
        album_to_kept_media_count: dict[AlbumId, int] = {}
        all_media_items_to_keep: dict[MediaItemId, MediaItem] = {}
        all_storage_ids_to_keep: set[GPhotosMediaItemKey] = set()

        queue: deque[AlbumId] = deque([root_album_id])
        while queue:
            album_id = queue.popleft()
            logger.debug(f'Processing {album_id}')

            kept_count = 0
            for media_item in media_items_by_album.get(album_id, []):
                existing_keys = [
                    key
                    for key in self.__get_storage_keys_for_media_item(media_item)
                    if key in all_storage_media_item_ids
                ]
                if not existing_keys:
                    logger.debug(
                        f'Removing storage item for {media_item.id} from {album_id}'
                    )
                    continue

                all_media_items_to_keep[media_item.id] = media_item
                all_storage_ids_to_keep.update(existing_keys)
                kept_count += 1

            album_to_kept_media_count[album_id] = kept_count

            for child_album_id in children_by_parent.get(album_id, []):
                if child_album_id not in visited_album_ids:
                    visited_album_ids.add(child_album_id)
                    tree_children[album_id].append(child_album_id)
                    queue.append(child_album_id)

        # Determine which reachable albums contain at least one kept media item
        # (directly or in a descendant album); empty non-root albums will be deleted.
        order: list[AlbumId] = []
        stack: list[AlbumId] = [root_album_id]
        while stack:
            node = stack.pop()
            order.append(node)
            for child in tree_children.get(node, []):
                stack.append(child)

        has_kept_media: dict[AlbumId, bool] = {}
        for album_id in reversed(order):
            has_own_media = album_to_kept_media_count.get(album_id, 0) > 0
            has_child_media = any(
                has_kept_media.get(child_id, False)
                for child_id in tree_children.get(album_id, [])
            )
            has_kept_media[album_id] = has_own_media or has_child_media

        album_ids_to_keep = {
            album_id
            for album_id in visited_album_ids
            if album_id == root_album_id or has_kept_media.get(album_id, False)
        }

        logger.info(
            "Finished finding all album ids, media item ids, and remote storage item "
            + "ids to keep"
        )
        return (
            album_ids_to_keep,
            all_media_items_to_keep,
            all_storage_ids_to_keep,
        )

    def __get_storage_keys_for_media_item(
        self, media_item: MediaItem
    ) -> list[GPhotosMediaItemKey]:
        keys: list[GPhotosMediaItemKey] = []
        if (
            media_item.gphotos_client_id is not None
            and media_item.gphotos_media_item_id is not None
        ):
            keys.append(
                GPhotosMediaItemKey(
                    media_item.gphotos_client_id,
                    media_item.gphotos_media_item_id,
                )
            )
        if (
            media_item.cloudinary_client_id is not None
            and media_item.cloudinary_media_item_id is not None
        ):
            keys.append(
                GPhotosMediaItemKey(
                    media_item.cloudinary_client_id,
                    media_item.cloudinary_media_item_id,
                )
            )
        return keys
