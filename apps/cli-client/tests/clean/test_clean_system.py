from datetime import datetime, timezone
import unittest
from unittest.mock import patch

from bson import ObjectId
import numpy as np

from photos_drive.clean.clean_system import (
    TRASH_ALBUM_TITLE,
    GPhotosMediaItemKey,
    SystemCleaner,
)
from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.albums.repository.base import UpdatedAlbumFields
from photos_drive.shared.core.albums.repository.mongodb import (
    MongoDBAlbumsRepository,
)
from photos_drive.shared.core.config.inmemory_config import InMemoryConfig
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.media_items.gps_location import GpsLocation
from photos_drive.shared.core.media_items.media_item import MediaItem
from photos_drive.shared.core.media_items.media_item_id import MediaItemId
from photos_drive.shared.core.media_items.repository.base import (
    CreateMediaItemRequest,
    UpdateMediaItemRequest,
)
from photos_drive.shared.core.media_items.repository.mongodb import (
    MongoDBMediaItemsRepository,
)
from photos_drive.shared.core.storage.cloudinary.clients_repository import (
    CloudinaryClientsRepository,
)
from photos_drive.shared.core.storage.cloudinary.testing import (
    FakeCloudinaryClient,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.testing import (
    FakeItemsRepository,
)
from photos_drive.shared.core.storage.gphotos.testing.fake_client import (
    FakeGPhotosClient,
)
from photos_drive.shared.core.storage.repository.union import (
    create_union_storage_repository_from_clients,
    create_union_storage_repository_from_gphotos_clients,
)
from photos_drive.shared.core.testing.mock_mongo_client import (
    create_mock_mongo_client,
)
from photos_drive.shared.features.llm.vector_stores.base_vector_store import (
    CreateMediaItemEmbeddingRequest,
)
from photos_drive.shared.features.llm.vector_stores.distributed_vector_store import (
    DistributedVectorStore,
)
from photos_drive.shared.features.llm.vector_stores.testing.fake_vector_store import (
    FakeVectorStore,
)
from photos_drive.shared.features.maps.repository.mongodb import (
    MongoDBMapCellsRepository,
)

MOCK_FILE_HASH = b'\x8a\x19\xdd\xdeg\xdd\x96\xf2'

MOCK_ALBUM_ID = AlbumId(
    ObjectId("5f50c31e8a7d4b1c9c9b0b22"),
    ObjectId("5f50c31e8a7d4b1c9c9b0b23"),
)

MOCK_DATE_TAKEN = datetime(2025, 6, 6, 14, 30, 0)

MOCK_LOCATION = GpsLocation(latitude=37.7749, longitude=-122.4194)


def _make_embedding(val: float = 1.0) -> np.ndarray:
    return np.full(8, val, dtype=np.float32)


class SystemCleanerTests(unittest.TestCase):
    def _build_env(self):
        mongodb_clients_repo = MongoDBClientsRepository()
        client_id = ObjectId()
        mongo_client = create_mock_mongo_client(1000)
        mongodb_clients_repo.add_mongodb_client(client_id, mongo_client)

        gphotos_client_id = ObjectId()
        gphotos_client = FakeGPhotosClient(FakeItemsRepository(), 'bob@gmail.com')
        gphotos_clients_repo = GPhotosClientsRepository()
        gphotos_clients_repo.add_gphotos_client(gphotos_client_id, gphotos_client)

        albums_repo = MongoDBAlbumsRepository(
            client_id,
            mongo_client,
            mongodb_clients_repo,
        )
        media_items_repo = MongoDBMediaItemsRepository(
            client_id,
            mongo_client,
            mongodb_clients_repo,
        )
        map_cells_repo = MongoDBMapCellsRepository(
            client_id,
            mongo_client,
            mongodb_clients_repo,
        )
        vector_store = DistributedVectorStore([FakeVectorStore(ObjectId(), "Store 1")])

        root_album = albums_repo.create_album('', None)
        config = InMemoryConfig()
        config.set_root_album_id(root_album.id)

        cleaner = SystemCleaner(
            config,
            albums_repo,
            media_items_repo,
            map_cells_repo,
            vector_store,
            create_union_storage_repository_from_gphotos_clients(gphotos_clients_repo),
            mongodb_clients_repo,
        )

        return (
            config,
            client_id,
            mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            map_cells_repo,
            vector_store,
            root_album,
            cleaner,
        )

    def test_clean_deletes_unattached_albums(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        # Attach 'Archives' in root album but others not
        archives_album = albums_repo.create_album('Archives', root_album.id)
        photos_album = albums_repo.create_album('Photos', None)
        album_2010 = albums_repo.create_album('2010', None)
        album_2011 = albums_repo.create_album('2011', None)

        # Add an image to Archives
        dog_upload_token = gphotos_client.media_items().upload_photo(
            './Archives/dog.png', 'dog.png'
        )
        media_items_results = (
            gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [dog_upload_token]
            )
        )
        media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id=media_items_results.newMediaItemResults[
                    0
                ].mediaItem.id,
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        # Act: clean the system
        items_to_delete = cleaner.find_item_to_delete()
        clean_results = cleaner.delete_items(items_to_delete)

        # Assert: check on the items to be deleted
        self.assertSetEqual(
            items_to_delete.album_ids_to_delete,
            set([photos_album.id, album_2010.id, album_2011.id]),
        )
        self.assertSetEqual(items_to_delete.media_item_ids_to_delete, set())
        self.assertSetEqual(items_to_delete.gphotos_media_item_ids_to_delete, set())
        self.assertSetEqual(items_to_delete.map_cell_media_item_ids_to_delete, set())
        self.assertSetEqual(items_to_delete.embedding_ids_to_delete, set())

        # Assert: check on clean results
        self.assertEqual(clean_results.num_albums_deleted, 3)
        self.assertEqual(clean_results.num_gmedia_items_moved_to_trash, 0)
        self.assertEqual(clean_results.num_media_items_deleted, 0)
        self.assertEqual(clean_results.num_map_cell_media_items_deleted, 0)
        self.assertEqual(clean_results.num_embeddings_deleted, 0)

        # Assert: check that there are only 2 albums: root and Archives
        albums = albums_repo.get_all_albums()
        self.assertEqual(len(albums), 2)
        self.assertEqual(albums[0].id, root_album.id)
        self.assertEqual(albums[1].id, archives_album.id)

        # Assert: check that there is only one photo: dog.png
        gmedia_items = gphotos_client.media_items().search_for_media_items()
        self.assertEqual(len(gmedia_items), 1)
        self.assertEqual(gmedia_items[0].filename, 'dog.png')

    def test_clean_with_trash_album_deletes_unattached_media_items(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)

        dog_upload_token = gphotos_client.media_items().upload_photo(
            './Archives/dog.png', 'dog.png'
        )
        dog_media_items_results = (
            gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [dog_upload_token]
            )
        )
        media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id=dog_media_items_results.newMediaItemResults[
                    0
                ].mediaItem.id,
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )
        cat_upload_token = gphotos_client.media_items().upload_photo(
            'cat.png', 'cat.png'
        )
        cat_media_items_results = (
            gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [cat_upload_token]
            )
        )
        cat_media_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='cat.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id=cat_media_items_results.newMediaItemResults[
                    0
                ].mediaItem.id,
                album_id=MOCK_ALBUM_ID,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        # Create empty trash album
        trash_album = gphotos_client.albums().create_album(TRASH_ALBUM_TITLE)

        # Act: clean the system
        items_to_delete = cleaner.find_item_to_delete()
        clean_results = cleaner.delete_items(items_to_delete)

        # Assert: check on items to be deleted
        self.assertSetEqual(items_to_delete.album_ids_to_delete, set())
        self.assertSetEqual(
            items_to_delete.media_item_ids_to_delete, set([cat_media_item.id])
        )
        self.assertSetEqual(
            items_to_delete.gphotos_media_item_ids_to_delete,
            set(
                [
                    GPhotosMediaItemKey(
                        client_id=ObjectId(gphotos_client_id),
                        object_id=cat_media_items_results.newMediaItemResults[
                            0
                        ].mediaItem.id,
                    )
                ]
            ),
        )

        # Assert: check on clean results
        self.assertEqual(clean_results.num_albums_deleted, 0)
        self.assertEqual(clean_results.num_gmedia_items_moved_to_trash, 1)
        self.assertEqual(clean_results.num_media_items_deleted, 1)

        # Assert: check that there are only 2 albums: root and Archives
        albums = albums_repo.get_all_albums()
        self.assertEqual(len(albums), 2)
        self.assertEqual(albums[0].id, root_album.id)
        self.assertEqual(albums[1].id, archives_album.id)

        # Assert: check that there is one photo in trash
        gmedia_items = gphotos_client.media_items().search_for_media_items(
            album_id=trash_album.id
        )
        self.assertEqual(len(gmedia_items), 1)
        self.assertEqual(gmedia_items[0].filename, 'cat.png')

    def test_clean_moves_unattached_gmedia_items_to_trash_album(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)

        dog_upload_token = gphotos_client.media_items().upload_photo(
            './Archives/dog.png', 'dog.png'
        )
        dog_media_items_results = (
            gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [dog_upload_token]
            )
        )
        media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id=dog_media_items_results.newMediaItemResults[
                    0
                ].mediaItem.id,
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )
        cat_upload_token = gphotos_client.media_items().upload_photo(
            'cat.png', 'cat.png'
        )
        cat_media_items_results = (
            gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [cat_upload_token]
            )
        )
        cat_media_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='cat.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id=cat_media_items_results.newMediaItemResults[
                    0
                ].mediaItem.id,
                album_id=MOCK_ALBUM_ID,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        # Act: clean the system
        items_to_delete = cleaner.find_item_to_delete()
        clean_results = cleaner.delete_items(items_to_delete)

        # Assert: check on items to be deleted
        self.assertSetEqual(items_to_delete.album_ids_to_delete, set())
        self.assertSetEqual(
            items_to_delete.media_item_ids_to_delete, set([cat_media_item.id])
        )
        self.assertSetEqual(
            items_to_delete.gphotos_media_item_ids_to_delete,
            set(
                [
                    GPhotosMediaItemKey(
                        client_id=ObjectId(gphotos_client_id),
                        object_id=cat_media_items_results.newMediaItemResults[
                            0
                        ].mediaItem.id,
                    )
                ]
            ),
        )

        # Assert: check on clean results
        self.assertEqual(clean_results.num_albums_deleted, 0)
        self.assertEqual(clean_results.num_gmedia_items_moved_to_trash, 1)
        self.assertEqual(clean_results.num_media_items_deleted, 1)

        # Assert: check that there are only 2 albums: root and Archives
        albums = albums_repo.get_all_albums()
        self.assertEqual(len(albums), 2)
        self.assertEqual(albums[0].id, root_album.id)
        self.assertEqual(albums[1].id, archives_album.id)

        # Assert: check that there is one photo in trash
        trash_album = next(
            filter(
                lambda x: x.title == TRASH_ALBUM_TITLE,
                gphotos_client.albums().list_albums(),
            )
        )
        gmedia_items = gphotos_client.media_items().search_for_media_items(
            album_id=trash_album.id
        )
        self.assertEqual(len(gmedia_items), 1)
        self.assertEqual(gmedia_items[0].filename, 'cat.png')

    def test_clean_prunes_albums_and_shows_them_in_items_to_delete(self):
        (
            _config,
            _client_id,
            _mongo_client,
            _gphotos_client_id,
            _gphotos_client,
            albums_repo,
            _media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)
        photos_album = albums_repo.create_album('Photos', archives_album.id)
        album_2010 = albums_repo.create_album('2010', photos_album.id)

        # Act: clean the system
        items_to_delete = cleaner.find_item_to_delete()
        clean_results = cleaner.delete_items(items_to_delete)

        # Assert: empty prunable albums are surfaced before confirmation
        self.assertSetEqual(
            items_to_delete.album_ids_to_delete,
            {archives_album.id, photos_album.id, album_2010.id},
        )
        self.assertSetEqual(items_to_delete.media_item_ids_to_delete, set())
        self.assertSetEqual(items_to_delete.gphotos_media_item_ids_to_delete, set())

        # Assert: check on clean results
        self.assertEqual(clean_results.num_albums_deleted, 3)
        self.assertEqual(clean_results.num_gmedia_items_moved_to_trash, 0)
        self.assertEqual(clean_results.num_media_items_deleted, 0)

        # Assert: check that there is only 1 album: root
        albums = albums_repo.get_all_albums()
        self.assertEqual(len(albums), 1)
        self.assertEqual(albums[0].id, root_album.id)

    def test_clean_deletes_media_items_with_false_album_id(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)

        cat_upload_token = gphotos_client.media_items().upload_photo(
            'cat.png', 'cat.png'
        )
        cat_media_items_results = (
            gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [cat_upload_token]
            )
        )
        media_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='cat.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id=cat_media_items_results.newMediaItemResults[
                    0
                ].mediaItem.id,
                album_id=MOCK_ALBUM_ID,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        # Act: clean the system
        items_to_delete = cleaner.find_item_to_delete()
        clean_results = cleaner.delete_items(items_to_delete)

        # Assert: check on items to delete
        self.assertSetEqual(items_to_delete.album_ids_to_delete, {archives_album.id})
        self.assertSetEqual(
            items_to_delete.media_item_ids_to_delete,
            set([media_item.id]),
        )
        self.assertSetEqual(
            items_to_delete.gphotos_media_item_ids_to_delete,
            set(
                [
                    GPhotosMediaItemKey(
                        client_id=ObjectId(gphotos_client_id),
                        object_id=cat_media_items_results.newMediaItemResults[
                            0
                        ].mediaItem.id,
                    )
                ]
            ),
        )

        # Assert: check on clean results
        self.assertEqual(clean_results.num_albums_deleted, 1)
        self.assertEqual(clean_results.num_gmedia_items_moved_to_trash, 1)
        self.assertEqual(clean_results.num_media_items_deleted, 1)

        # Assert: check the albums
        albums = albums_repo.get_all_albums()
        self.assertEqual(len(albums), 1)
        self.assertEqual(albums[0].id, root_album.id)

    def test_clean_fixes_albums_with_false_gmedia_item_ids(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)

        cat_upload_token = gphotos_client.media_items().upload_photo(
            'cat.png', 'cat.png'
        )
        cat_media_items_results = (
            gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [cat_upload_token]
            )
        )
        cat_media_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='cat.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id=cat_media_items_results.newMediaItemResults[
                    0
                ].mediaItem.id,
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        # Add a new photo to DB but not to gphotos
        false_media_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=ObjectId(gphotos_client_id),
                gphotos_media_item_id='123',
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        # Act: clean the system
        items_to_delete = cleaner.find_item_to_delete()
        clean_results = cleaner.delete_items(items_to_delete)

        # Assert: check on items to delete
        self.assertSetEqual(items_to_delete.album_ids_to_delete, set())
        self.assertSetEqual(
            items_to_delete.media_item_ids_to_delete,
            set([false_media_item.id]),
        )
        self.assertSetEqual(items_to_delete.gphotos_media_item_ids_to_delete, set())

        # Assert: check on clean results
        self.assertEqual(clean_results.num_albums_deleted, 0)
        self.assertEqual(clean_results.num_gmedia_items_moved_to_trash, 0)
        self.assertEqual(clean_results.num_media_items_deleted, 1)

        # Assert: check the albums
        albums = albums_repo.get_all_albums()
        self.assertEqual(len(albums), 2)
        self.assertEqual(albums[0].id, root_album.id)
        self.assertEqual(albums[1].id, archives_album.id)

        # Assert: check on the media items
        media_items = media_items_repo.get_all_media_items()
        self.assertEqual(len(media_items), 1)
        self.assertEqual(media_items[0], cat_media_item)

    def test_clean_deletes_map_cells_and_embeddings_for_deleted_media_items(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            map_cells_repo,
            vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)

        # Kept geolocated media item
        dog_token = gphotos_client.media_items().upload_photo('dog.png', 'dog.png')
        dog_g_id = (
            gphotos_client.media_items()
            .add_uploaded_photos_to_gphotos([dog_token])
            .newMediaItemResults[0]
            .mediaItem.id
        )
        dog_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=MOCK_LOCATION,
                gphotos_client_id=gphotos_client_id,
                gphotos_media_item_id=dog_g_id,
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )
        map_cells_repo.add_media_item(dog_item)
        dog_emb = vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=_make_embedding(1.0),
                    media_item_id=dog_item.id,
                    date_taken=MOCK_DATE_TAKEN,
                )
            ]
        )[0]

        # Unlinked geolocated media item (pointing to missing album)
        cat_token = gphotos_client.media_items().upload_photo('cat.png', 'cat.png')
        cat_g_id = (
            gphotos_client.media_items()
            .add_uploaded_photos_to_gphotos([cat_token])
            .newMediaItemResults[0]
            .mediaItem.id
        )
        cat_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='cat.png',
                file_hash=MOCK_FILE_HASH,
                location=MOCK_LOCATION,
                gphotos_client_id=gphotos_client_id,
                gphotos_media_item_id=cat_g_id,
                album_id=MOCK_ALBUM_ID,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )
        map_cells_repo.add_media_item(cat_item)
        cat_emb = vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=_make_embedding(2.0),
                    media_item_id=cat_item.id,
                    date_taken=MOCK_DATE_TAKEN,
                )
            ]
        )[0]

        # Act
        items_to_delete = cleaner.find_item_to_delete()
        results = cleaner.delete_items(items_to_delete)

        # Assert
        self.assertSetEqual(
            items_to_delete.map_cell_media_item_ids_to_delete, {cat_item.id}
        )
        self.assertSetEqual(items_to_delete.embedding_ids_to_delete, {cat_emb.id})
        self.assertEqual(results.num_map_cell_media_items_deleted, 1)
        self.assertEqual(results.num_embeddings_deleted, 1)

        # Kept item's map cells and embedding remain; deleted item's are gone
        self.assertSetEqual(map_cells_repo.get_all_media_item_ids(), {dog_item.id})
        self.assertEqual(
            vector_store.get_all_embedding_media_item_ids(),
            {dog_emb.id: dog_item.id},
        )

    def test_clean_deletes_preexisting_orphaned_map_cells_and_embeddings(self):
        (
            _config,
            client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            map_cells_repo,
            vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)

        # Kept media item WITHOUT location (stale map cells for it should be removed!)
        dog_token = gphotos_client.media_items().upload_photo('dog.png', 'dog.png')
        dog_g_id = (
            gphotos_client.media_items()
            .add_uploaded_photos_to_gphotos([dog_token])
            .newMediaItemResults[0]
            .mediaItem.id
        )
        dog_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=gphotos_client_id,
                gphotos_media_item_id=dog_g_id,
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )
        # Seed stale map cells for dog_item even though it has location=None
        map_cells_repo.add_media_item(
            MediaItem(
                id=dog_item.id,
                file_name=dog_item.file_name,
                file_hash=dog_item.file_hash,
                location=MOCK_LOCATION,
                gphotos_client_id=dog_item.gphotos_client_id,
                gphotos_media_item_id=dog_item.gphotos_media_item_id,
                album_id=dog_item.album_id,
                width=dog_item.width,
                height=dog_item.height,
                date_taken=dog_item.date_taken,
                embedding_id=None,
                mime_type=dog_item.mime_type,
            )
        )

        # Seed orphaned map cells and embedding for a media item that doesn't exist
        orphan_media_id = MediaItemId(client_id, ObjectId())
        map_cells_repo.add_media_item(
            MediaItem(
                id=orphan_media_id,
                file_name='ghost.png',
                file_hash=MOCK_FILE_HASH,
                location=MOCK_LOCATION,
                gphotos_client_id=gphotos_client_id,
                gphotos_media_item_id='ghost',
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )
        orphan_emb = vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=_make_embedding(3.0),
                    media_item_id=orphan_media_id,
                    date_taken=MOCK_DATE_TAKEN,
                )
            ]
        )[0]
        dog_emb = vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=_make_embedding(1.0),
                    media_item_id=dog_item.id,
                    date_taken=MOCK_DATE_TAKEN,
                )
            ]
        )[0]

        # Act
        items_to_delete = cleaner.find_item_to_delete()
        results = cleaner.delete_items(items_to_delete)

        # Assert
        self.assertSetEqual(items_to_delete.media_item_ids_to_delete, set())
        self.assertSetEqual(
            items_to_delete.map_cell_media_item_ids_to_delete,
            {orphan_media_id, dog_item.id},
        )
        self.assertSetEqual(items_to_delete.embedding_ids_to_delete, {orphan_emb.id})
        self.assertEqual(results.num_map_cell_media_items_deleted, 2)
        self.assertEqual(results.num_embeddings_deleted, 1)

        self.assertEqual(map_cells_repo.get_all_media_item_ids(), set())
        self.assertEqual(
            vector_store.get_all_embedding_media_item_ids(),
            {dog_emb.id: dog_item.id},
        )

    def test_clean_deduplicates_vector_embeddings_for_kept_media_item(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            _map_cells_repo,
            vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)
        dog_token = gphotos_client.media_items().upload_photo('dog.png', 'dog.png')
        dog_g_id = (
            gphotos_client.media_items()
            .add_uploaded_photos_to_gphotos([dog_token])
            .newMediaItemResults[0]
            .mediaItem.id
        )
        dog_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=gphotos_client_id,
                gphotos_media_item_id=dog_g_id,
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        # Insert 2 duplicate embeddings for the same kept media item
        embs = vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=_make_embedding(1.0),
                    media_item_id=dog_item.id,
                    date_taken=MOCK_DATE_TAKEN,
                ),
                CreateMediaItemEmbeddingRequest(
                    embedding=_make_embedding(1.0),
                    media_item_id=dog_item.id,
                    date_taken=MOCK_DATE_TAKEN,
                ),
            ]
        )
        # Mark embs[1] as the media_item's preferred embedding_id
        media_items_repo.update_many_media_items(
            [
                UpdateMediaItemRequest(
                    media_item_id=dog_item.id,
                    new_embedding_id=embs[1].id,
                )
            ]
        )

        items_to_delete = cleaner.find_item_to_delete()
        results = cleaner.delete_items(items_to_delete)

        self.assertSetEqual(items_to_delete.embedding_ids_to_delete, {embs[0].id})
        self.assertEqual(results.num_embeddings_deleted, 1)
        self.assertEqual(
            vector_store.get_all_embedding_media_item_ids(),
            {embs[1].id: dog_item.id},
        )

    def test_clean_skips_gmedia_items_already_in_trash_album(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            _albums_repo,
            _media_items_repo,
            _map_cells_repo,
            _vector_store,
            _root_album,
            cleaner,
        ) = self._build_env()

        # Upload an unlinked photo and run clean once
        cat_token = gphotos_client.media_items().upload_photo('cat.png', 'cat.png')
        cat_g_id = (
            gphotos_client.media_items()
            .add_uploaded_photos_to_gphotos([cat_token])
            .newMediaItemResults[0]
            .mediaItem.id
        )

        first_items = cleaner.find_item_to_delete()
        self.assertSetEqual(
            first_items.gphotos_media_item_ids_to_delete,
            {GPhotosMediaItemKey(gphotos_client_id, cat_g_id)},
        )
        cleaner.delete_items(first_items)

        # Running clean a second time should NOT re-flag the already-trashed photo
        second_items = cleaner.find_item_to_delete()
        self.assertSetEqual(second_items.gphotos_media_item_ids_to_delete, set())

    def test_clean_propagates_errors_when_trashing_gmedia_items(self):
        (
            _config,
            _client_id,
            _mongo_client,
            _gphotos_client_id,
            gphotos_client,
            _albums_repo,
            _media_items_repo,
            _map_cells_repo,
            _vector_store,
            _root_album,
            cleaner,
        ) = self._build_env()

        cat_token = gphotos_client.media_items().upload_photo('cat.png', 'cat.png')
        gphotos_client.media_items().add_uploaded_photos_to_gphotos([cat_token])

        items_to_delete = cleaner.find_item_to_delete()
        with patch.object(
            gphotos_client.albums(),
            'add_photos_to_album',
            side_effect=RuntimeError('GPhotos API error'),
        ):
            with self.assertRaises(RuntimeError):
                cleaner.delete_items(items_to_delete)

    def test_clean_handles_cycle_in_albums_without_infinite_loop(self):
        (
            _config,
            _client_id,
            _mongo_client,
            _gphotos_client_id,
            _gphotos_client,
            albums_repo,
            _media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        album_a = albums_repo.create_album('A', root_album.id)
        album_b = albums_repo.create_album('B', album_a.id)
        # Introduce a cycle reachable from root: root -> A -> B -> root
        albums_repo.update_album(
            root_album.id, UpdatedAlbumFields(new_parent_album_id=album_b.id)
        )

        items_to_delete = cleaner.find_item_to_delete()
        results = cleaner.delete_items(items_to_delete)

        self.assertSetEqual(
            items_to_delete.album_ids_to_delete, {album_a.id, album_b.id}
        )
        self.assertEqual(results.num_albums_deleted, 2)
        self.assertEqual(len(albums_repo.get_all_albums()), 1)

    def test_clean_deletes_album_that_becomes_empty_after_invalid_media_removed(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            _gphotos_client,
            albums_repo,
            media_items_repo,
            _map_cells_repo,
            _vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)
        # Only media item in Archives references a non-existent GPhotos item
        false_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='ghost.png',
                file_hash=MOCK_FILE_HASH,
                location=None,
                gphotos_client_id=gphotos_client_id,
                gphotos_media_item_id='nonexistent',
                album_id=archives_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )

        items_to_delete = cleaner.find_item_to_delete()
        results = cleaner.delete_items(items_to_delete)

        self.assertSetEqual(items_to_delete.album_ids_to_delete, {archives_album.id})
        self.assertSetEqual(items_to_delete.media_item_ids_to_delete, {false_item.id})
        self.assertEqual(results.num_albums_deleted, 1)
        self.assertEqual(results.num_media_items_deleted, 1)
        self.assertEqual(len(albums_repo.get_all_albums()), 1)

    def test_clean_avoids_per_album_db_queries(self):
        (
            _config,
            _client_id,
            _mongo_client,
            gphotos_client_id,
            gphotos_client,
            albums_repo,
            media_items_repo,
            map_cells_repo,
            vector_store,
            root_album,
            cleaner,
        ) = self._build_env()

        archives_album = albums_repo.create_album('Archives', root_album.id)
        sub_album = albums_repo.create_album('2025', archives_album.id)
        empty_album = albums_repo.create_album('Empty', archives_album.id)

        dog_token = gphotos_client.media_items().upload_photo('dog.png', 'dog.png')
        dog_g_id = (
            gphotos_client.media_items()
            .add_uploaded_photos_to_gphotos([dog_token])
            .newMediaItemResults[0]
            .mediaItem.id
        )
        dog_item = media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name='dog.png',
                file_hash=MOCK_FILE_HASH,
                location=MOCK_LOCATION,
                gphotos_client_id=gphotos_client_id,
                gphotos_media_item_id=dog_g_id,
                album_id=sub_album.id,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/png',
            )
        )
        map_cells_repo.add_media_item(dog_item)
        vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=_make_embedding(1.0),
                    media_item_id=dog_item.id,
                    date_taken=MOCK_DATE_TAKEN,
                )
            ]
        )

        with (
            patch.object(
                albums_repo, 'get_album_by_id', wraps=albums_repo.get_album_by_id
            ) as mock_get_album,
            patch.object(
                albums_repo,
                'find_child_albums',
                wraps=albums_repo.find_child_albums,
            ) as mock_find_children,
            patch.object(
                media_items_repo,
                'find_media_items',
                wraps=media_items_repo.find_media_items,
            ) as mock_find_media,
            patch.object(
                media_items_repo,
                'get_num_media_items_in_album',
                wraps=media_items_repo.get_num_media_items_in_album,
            ) as mock_count_media,
        ):
            items_to_delete = cleaner.find_item_to_delete()
            results = cleaner.delete_items(items_to_delete)

            mock_get_album.assert_not_called()
            mock_find_children.assert_not_called()
            mock_find_media.assert_not_called()
            mock_count_media.assert_not_called()

        self.assertSetEqual(items_to_delete.album_ids_to_delete, {empty_album.id})
        self.assertEqual(results.num_albums_deleted, 1)

    def test_clean_raises_if_root_album_missing(self):
        (
            config,
            client_id,
            _mongo_client,
            _gphotos_client_id,
            _gphotos_client,
            _albums_repo,
            _media_items_repo,
            _map_cells_repo,
            _vector_store,
            _root_album,
            cleaner,
        ) = self._build_env()

        config.set_root_album_id(AlbumId(client_id, ObjectId()))

        with self.assertRaises(ValueError):
            cleaner.find_item_to_delete()

    def test_system_cleaner_deletes_orphaned_cloudinary_assets_directly(self):
        mongo_client_id = ObjectId()
        mongo_client = create_mock_mongo_client(1000 * 1024 * 1024)
        mongo_repo = MongoDBClientsRepository()
        mongo_repo.add_mongodb_client(mongo_client_id, mongo_client)

        albums_repo = MongoDBAlbumsRepository(mongo_client_id, mongo_client, mongo_repo)
        media_repo = MongoDBMediaItemsRepository(
            mongo_client_id, mongo_client, mongo_repo
        )
        map_cells_repo = MongoDBMapCellsRepository(
            mongo_client_id, mongo_client, mongo_repo
        )
        root_album = albums_repo.create_album("", None)

        cfg = InMemoryConfig()
        cfg.set_root_album_id(root_album.id)

        cld_client_id = ObjectId()
        cld_client = FakeCloudinaryClient("cld", limit=10**9)
        cld_client.items.update({"image:pd_keep", "image:pd_orphan"})

        cloudinary_clients_repo = CloudinaryClientsRepository()
        cloudinary_clients_repo.add_cloudinary_client(cld_client_id, cld_client)
        storage_repo = create_union_storage_repository_from_clients(
            GPhotosClientsRepository(), cloudinary_clients_repo
        )

        media_repo.create_media_item(
            CreateMediaItemRequest(
                file_name="keep.jpg",
                file_hash=b"h1",
                location=None,
                gphotos_client_id=None,
                gphotos_media_item_id=None,
                album_id=root_album.id,
                width=100,
                height=100,
                date_taken=datetime(2025, 1, 1, tzinfo=timezone.utc),
                embedding_id=None,
                mime_type="image/jpeg",
                cloudinary_client_id=cld_client_id,
                cloudinary_media_item_id="image:pd_keep",
            )
        )

        persisted = media_repo.get_all_media_items()[0]
        self.assertIsNone(persisted.gphotos_client_id)
        self.assertEqual(persisted.cloudinary_client_id, cld_client_id)
        self.assertEqual(persisted.cloudinary_media_item_id, "image:pd_keep")

        cleaner = SystemCleaner(
            cfg,
            albums_repo,
            media_repo,
            map_cells_repo,
            FakeVectorStore(),
            storage_repo,
            mongo_repo,
        )
        to_delete = cleaner.find_item_to_delete()
        self.assertEqual(len(to_delete.gphotos_media_item_ids_to_delete), 1)

        results = cleaner.delete_items(to_delete)
        self.assertEqual(results.num_gmedia_items_moved_to_trash, 1)
        self.assertEqual(cld_client.deleted_ids, ["image:pd_orphan"])
        self.assertEqual(cld_client.items, {"image:pd_keep"})
