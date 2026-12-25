from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
import logging
from typing import Dict, Optional

from bson.objectid import ObjectId

from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.albums.albums_pruner import AlbumsPruner
from photos_drive.shared.core.albums.repository.base import AlbumsRepository
from photos_drive.shared.core.config.config import Config
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.databases.transactions import (
    TransactionsContext,
)
from photos_drive.shared.core.media_items.media_item import MediaItem
from photos_drive.shared.core.media_items.media_item_id import MediaItemId
from photos_drive.shared.core.media_items.repository.base import (
    FindMediaItemRequest,
    MediaItemsRepository,
)
from photos_drive.shared.core.storage.gphotos.albums import Album as GAlbum
from photos_drive.shared.core.storage.gphotos.client import GPhotosClientV2
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.features.llm.vector_stores.base_vector_store import (
    BaseVectorStore,
    MediaItemEmbeddingId,
)
from photos_drive.shared.features.maps.repository.base import MapCellsRepository

logger = logging.getLogger(__name__)

TRASH_ALBUM_TITLE = 'To delete'


@dataclass(frozen=True)
class GPhotosMediaItemKey:
    """
    Represents the key of a media item in Google Photos.
    Since Google Photos media items are distributed across different Google Photo
    accounts, it consists of the Google Photos Account client ID and the Google Photos
    media item ID.

    Attributes:
        client_id (ObjectId): The ID of the Google Photos account that it is saved
            under.
        object_id (str): The object ID of the media item in Google Photos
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
        gphotos_clients_repo: GPhotosClientsRepository,
        mongodb_clients_repo: MongoDBClientsRepository,
    ):
        self.__config = config
        self.__albums_repo = albums_repo
        self.__media_items_repo = media_items_repo
        self.__map_cells_repo = map_cells_repo
        self.__vector_store = vector_store
        self.__gphotos_clients_repo = gphotos_clients_repo
        self.__mongodb_clients_repo = mongodb_clients_repo

    def find_item_to_delete(self) -> ItemsToDelete:
        # Step 1: Find all albums
        all_album_ids = self.__find_all_albums()
        logger.info(f'Found {len(all_album_ids)} albums')

        # Step 2: Find all media items
        all_media_item_ids = self.__find_all_media_items()
        logger.info(f'Found {len(all_media_item_ids)} media items')

        # Step 3: Find all gphoto media items and items already in the trash album
        all_gphoto_media_item_ids, trashed_gphoto_media_item_ids = (
            self.__find_all_gmedia_items()
        )
        logger.info(
            f'Found {len(all_gphoto_media_item_ids)} gmedia items '
            + f'({len(trashed_gphoto_media_item_ids)} already in trash)'
        )

        # Step 4: Find all map cell media item IDs and vector store embeddings
        all_map_cell_media_item_ids = self.__map_cells_repo.get_all_media_item_ids()
        logger.info(
            f'Found map cells for {len(all_map_cell_media_item_ids)} media items'
        )

        all_embedding_id_to_media_item_id = (
            self.__vector_store.get_all_embedding_media_item_ids()
        )
        logger.info(f'Found {len(all_embedding_id_to_media_item_id)} vector embeddings')

        # Step 5: Find all the content that we want to keep
        album_ids_to_keep, media_items_to_keep, gmedia_item_ids_to_keep = (
            self.__find_content_to_keep(all_gphoto_media_item_ids)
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
            + f'{len(gmedia_item_ids_to_keep)} gmedia items'
        )

        # Step 6: Compute all items to delete
        album_ids_to_delete = all_album_ids - album_ids_to_keep
        media_item_ids_to_delete = all_media_item_ids - media_item_ids_to_keep
        gphoto_media_item_ids_to_delete = (
            all_gphoto_media_item_ids
            - gmedia_item_ids_to_keep
            - trashed_gphoto_media_item_ids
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
            gphotos_media_item_ids_to_delete=gphoto_media_item_ids_to_delete,
            map_cell_media_item_ids_to_delete=map_cell_media_item_ids_to_delete,
            embedding_ids_to_delete=embedding_ids_to_delete,
        )

    def delete_items(self, items_to_delete: ItemsToDelete) -> CleanupResults:
        logger.info(f'Deleting {len(items_to_delete.album_ids_to_delete)} albums.')
        self.__albums_repo.delete_many_albums(list(items_to_delete.album_ids_to_delete))

        # Delete all unlinked media items
        logger.info(
            f'Deleting {len(items_to_delete.media_item_ids_to_delete)} media items.'
        )
        self.__media_items_repo.delete_many_media_items(
            list(items_to_delete.media_item_ids_to_delete)
        )

        # Delete all orphaned / stale map cells
        logger.info(
            'Deleting map cells for '
            + f'{len(items_to_delete.map_cell_media_item_ids_to_delete)} media items.'
        )
        self.__map_cells_repo.remove_many_media_items(
            list(items_to_delete.map_cell_media_item_ids_to_delete)
        )

        # Delete all orphaned / duplicate vector embeddings
        logger.info(
            f'Deleting {len(items_to_delete.embedding_ids_to_delete)} '
            + 'vector embeddings.'
        )
        self.__vector_store.delete_media_item_embeddings_by_ids(
            list(items_to_delete.embedding_ids_to_delete)
        )

        # Move all unlinked gphoto media items to trash
        logger.info(
            f'Trashing {len(items_to_delete.gphotos_media_item_ids_to_delete)} photos'
        )
        self.__move_gmedia_items_to_trash(
            list(items_to_delete.gphotos_media_item_ids_to_delete)
        )

        # Prune any remaining empty leaf albums in the tree
        num_albums_pruned = self.__prune_albums()

        return CleanupResults(
            num_media_items_deleted=len(items_to_delete.media_item_ids_to_delete),
            num_albums_deleted=len(items_to_delete.album_ids_to_delete)
            + num_albums_pruned,
            num_gmedia_items_moved_to_trash=len(
                items_to_delete.gphotos_media_item_ids_to_delete
            ),
            num_map_cell_media_items_deleted=len(
                items_to_delete.map_cell_media_item_ids_to_delete
            ),
            num_embeddings_deleted=len(items_to_delete.embedding_ids_to_delete),
        )

    def __find_all_albums(self) -> set[AlbumId]:
        logger.info("Finding all albums")
        album_ids = [item.id for item in self.__albums_repo.get_all_albums()]

        logger.info("Finished finding all albums")
        return set(album_ids)

    def __find_all_media_items(self) -> set[MediaItemId]:
        logger.info("Finding all media items")
        media_item_ids = [
            item.id for item in self.__media_items_repo.get_all_media_items()
        ]

        logger.info("Finished finding all media items")
        return set(media_item_ids)

    def __find_all_gmedia_items(
        self,
    ) -> tuple[set[GPhotosMediaItemKey], set[GPhotosMediaItemKey]]:
        logger.info("Finding all gmedia items")

        def fetch_media_items(
            client_id: ObjectId, client: GPhotosClientV2
        ) -> tuple[list[GPhotosMediaItemKey], list[GPhotosMediaItemKey]]:
            """Fetch all media items and already-trashed items for a given client."""
            raw_gmedia_items = client.media_items().get_all_media_items()
            all_items = [
                GPhotosMediaItemKey(client_id, raw_gmedia_item.id)
                for raw_gmedia_item in raw_gmedia_items
            ]

            trashed_items: list[GPhotosMediaItemKey] = []
            for album in client.albums().list_albums():
                if album.title == TRASH_ALBUM_TITLE:
                    for item in client.media_items().search_for_media_items(
                        album_id=album.id
                    ):
                        trashed_items.append(GPhotosMediaItemKey(client_id, item.id))

            return all_items, trashed_items

        clients = list(self.__gphotos_clients_repo.get_all_clients())

        # Use ThreadPoolExecutor to parallelize media item fetching
        gmedia_item_ids: list[GPhotosMediaItemKey] = []
        trashed_gmedia_item_ids: list[GPhotosMediaItemKey] = []
        with ThreadPoolExecutor() as executor:
            futures = [
                executor.submit(fetch_media_items, client_id, client)
                for client_id, client in clients
            ]

            for future in as_completed(futures):
                client_all_items, client_trashed_items = future.result()
                gmedia_item_ids.extend(client_all_items)
                trashed_gmedia_item_ids.extend(client_trashed_items)

        logger.info("Finished finding all gmedia items")

        return set(gmedia_item_ids), set(trashed_gmedia_item_ids)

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
        all_gphoto_media_item_ids: set[GPhotosMediaItemKey],
    ) -> tuple[set[AlbumId], dict[MediaItemId, MediaItem], set[GPhotosMediaItemKey]]:
        logger.info(
            "Finding all album ids, media item ids, and gphoto media item ids to keep"
        )

        root_album_id = self.__config.get_root_album_id()
        visited_album_ids: set[AlbumId] = {root_album_id}
        tree_children: dict[AlbumId, list[AlbumId]] = defaultdict(list)
        album_to_kept_media_count: dict[AlbumId, int] = {}
        all_media_items_to_keep: dict[MediaItemId, MediaItem] = {}
        all_gmedia_ids_to_keep: list[GPhotosMediaItemKey] = []

        def process_album(
            album_id: AlbumId,
        ) -> tuple[list[MediaItem], list[GPhotosMediaItemKey], list[AlbumId]]:
            album = self.__albums_repo.get_album_by_id(album_id)
            logger.debug(f'Processing {album.id}')

            # Process media items
            media_items_to_keep: list[MediaItem] = []
            gmedia_ids_to_keep: list[GPhotosMediaItemKey] = []

            for media_item in self.__media_items_repo.find_media_items(
                FindMediaItemRequest(album_id=album_id)
            ):
                gphotos_media_item_id = GPhotosMediaItemKey(
                    media_item.gphotos_client_id,
                    media_item.gphotos_media_item_id,
                )

                if gphotos_media_item_id not in all_gphoto_media_item_ids:
                    logger.debug(
                        f'Removing gmedia item {gphotos_media_item_id} from {album.id}'
                    )
                    continue

                media_items_to_keep.append(media_item)
                gmedia_ids_to_keep.append(gphotos_media_item_id)

            # Process child albums
            child_album_ids = [
                child_album.id
                for child_album in self.__albums_repo.find_child_albums(album.id)
            ]

            # Return data for merging and the next BFS frontier.
            return (
                media_items_to_keep,
                gmedia_ids_to_keep,
                child_album_ids,
            )

        with ThreadPoolExecutor() as executor:
            cur_level = [root_album_id]
            while len(cur_level) > 0:
                # Submit all albums at the current level.
                futures = {
                    executor.submit(process_album, album_id): album_id
                    for album_id in cur_level
                }

                new_level: list[AlbumId] = []
                for future in as_completed(futures):
                    local_media_items, local_gmedia_ids, child_album_ids = (
                        future.result()
                    )
                    album_id = futures[future]

                    album_to_kept_media_count[album_id] = len(local_media_items)
                    for media_item in local_media_items:
                        all_media_items_to_keep[media_item.id] = media_item
                    all_gmedia_ids_to_keep += local_gmedia_ids

                    for child_album_id in child_album_ids:
                        if child_album_id not in visited_album_ids:
                            visited_album_ids.add(child_album_id)
                            tree_children[album_id].append(child_album_id)
                            new_level.append(child_album_id)

                cur_level = new_level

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
            "Finished finding all album ids, media item ids, and gphoto media item ids "
            + "to keep"
        )
        return (
            album_ids_to_keep,
            all_media_items_to_keep,
            set(all_gmedia_ids_to_keep),
        )

    def __move_gmedia_items_to_trash(self, gmedia_item_keys: list[GPhotosMediaItemKey]):
        logger.info("Moving deleted GPhoto media items to trash album")

        client_id_to_gmedia_item_ids: Dict[ObjectId, list[GPhotosMediaItemKey]] = {}
        for key in gmedia_item_keys:
            if key.client_id not in client_id_to_gmedia_item_ids:
                client_id_to_gmedia_item_ids[key.client_id] = []

            client_id_to_gmedia_item_ids[key.client_id].append(key)

        def process_client(
            client_id: ObjectId,
            gmedia_item_ids: list[GPhotosMediaItemKey],
        ):
            client = self.__gphotos_clients_repo.get_client_by_id(client_id)
            trash_album = self.__find_or_create_trash_album(client)

            self.__move_gmedia_item_ids_to_album_safely(
                client,
                trash_album.id,
                [media_item_id.object_id for media_item_id in gmedia_item_ids],
            )

        with ThreadPoolExecutor() as executor:
            futures = [
                executor.submit(
                    process_client, client_id, client_id_to_gmedia_item_ids[client_id]
                )
                for client_id in client_id_to_gmedia_item_ids
            ]
            for future in as_completed(futures):
                future.result()

        logger.info("Finished moving deleted GPhoto media items to trash album")

    def __find_or_create_trash_album(self, client: GPhotosClientV2) -> GAlbum:
        trash_album: GAlbum | None = None
        for album in client.albums().list_albums():
            if album.title == TRASH_ALBUM_TITLE:
                trash_album = album
                break

        if not trash_album:
            trash_album = client.albums().create_album(TRASH_ALBUM_TITLE)

        return trash_album

    def __move_gmedia_item_ids_to_album_safely(
        self, client: GPhotosClientV2, galbum_id: str, gmedia_item_ids: list[str]
    ):
        MAX_UPLOAD_TOKEN_LENGTH_PER_CALL = 50

        for i in range(0, len(gmedia_item_ids), MAX_UPLOAD_TOKEN_LENGTH_PER_CALL):
            chunked_gmedia_item_ids = gmedia_item_ids[
                i : i + MAX_UPLOAD_TOKEN_LENGTH_PER_CALL
            ]
            client.albums().add_photos_to_album(galbum_id, chunked_gmedia_item_ids)

    def __prune_albums(self) -> int:
        def process_album(album_id: AlbumId) -> tuple[list[AlbumId], Optional[AlbumId]]:
            album = self.__albums_repo.get_album_by_id(album_id)

            child_album_ids = [
                child_album.id
                for child_album in self.__albums_repo.find_child_albums(album.id)
            ]
            num_media_items = self.__media_items_repo.get_num_media_items_in_album(
                album_id
            )
            prune_album_id = (
                album_id if len(child_album_ids) == 0 and num_media_items == 0 else None
            )

            return child_album_ids, prune_album_id

        logger.info("Pruning albums")
        empty_leaf_album_ids = []
        root_album_id = self.__config.get_root_album_id()
        visited_album_ids: set[AlbumId] = {root_album_id}

        with ThreadPoolExecutor() as executor:
            current_level = [root_album_id]
            while current_level:
                futures = [
                    executor.submit(process_album, album_id)
                    for album_id in current_level
                ]
                next_level = []
                for future in as_completed(futures):
                    children, prune_id = future.result()
                    for child_id in children:
                        if child_id not in visited_album_ids:
                            visited_album_ids.add(child_id)
                            next_level.append(child_id)

                    if prune_id is not None:
                        empty_leaf_album_ids.append(prune_id)

                current_level = next_level

        total_albums_pruned = 0
        pruner = AlbumsPruner(
            root_album_id, self.__albums_repo, self.__media_items_repo
        )
        for album_id in empty_leaf_album_ids:
            with TransactionsContext(self.__mongodb_clients_repo):
                total_albums_pruned += pruner.prune_album(album_id)

        logger.info("Finished pruning albums")
        return total_albums_pruned
