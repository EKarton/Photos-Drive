from datetime import datetime, timezone
import os
import tempfile
import unittest
from unittest.mock import patch

from bson import ObjectId
import numpy as np
from typer.testing import CliRunner

from photos_drive.cli.app import build_app
from photos_drive.shared.core.albums.repository.mongodb import (
    MongoDBAlbumsRepository,
)
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.media_items.gps_location import GpsLocation
from photos_drive.shared.core.media_items.media_item import MediaItem
from photos_drive.shared.core.media_items.media_item_id import MediaItemId
from photos_drive.shared.core.media_items.repository.base import CreateMediaItemRequest
from photos_drive.shared.core.media_items.repository.mongodb import (
    MongoDBMediaItemsRepository,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.testing import (
    FakeGPhotosClient,
    FakeItemsRepository,
)
from photos_drive.shared.core.testing.mock_mongo_client import (
    create_mock_mongo_client,
)
from photos_drive.shared.features.llm.vector_stores.base_vector_store import (
    CreateMediaItemEmbeddingRequest,
)
from photos_drive.shared.features.llm.vector_stores.testing.fake_vector_store import (
    FakeVectorStore,
)
from photos_drive.shared.features.maps.repository.mongodb import (
    MongoDBMapCellsRepository,
)

MOCK_DATE_TAKEN = datetime(2025, 6, 6, 14, 30, 0, tzinfo=timezone.utc)
MOCK_LOCATION = GpsLocation(latitude=37.7749, longitude=-122.4194)


class TestCleanCli(unittest.TestCase):
    def setUp(self):
        # 1. Set up mock MongoDB, GPhotos, and Vector Store environments
        self.mongodb_client_id = ObjectId()
        self.mock_mongo_client = create_mock_mongo_client(1000 * 1024 * 1024)
        self.mongodb_clients_repo = MongoDBClientsRepository()
        self.mongodb_clients_repo.add_mongodb_client(
            self.mongodb_client_id, self.mock_mongo_client
        )

        self.gphotos_client_id = ObjectId()
        self.fake_gitems_repo = FakeItemsRepository()
        self.fake_gphotos_client = FakeGPhotosClient(
            self.fake_gitems_repo, "test@gmail.com"
        )
        self.gphotos_clients_repo = GPhotosClientsRepository()
        self.gphotos_clients_repo.add_gphotos_client(
            self.gphotos_client_id, self.fake_gphotos_client
        )

        self.fake_vector_store = FakeVectorStore(ObjectId(), "TestVectorStore")

        # 2. Initialize repositories for seeding
        self.albums_repo = MongoDBAlbumsRepository(
            self.mongodb_client_id, self.mock_mongo_client, self.mongodb_clients_repo
        )
        self.media_items_repo = MongoDBMediaItemsRepository(
            self.mongodb_client_id, self.mock_mongo_client, self.mongodb_clients_repo
        )
        self.map_cells_repo = MongoDBMapCellsRepository(
            self.mongodb_client_id, self.mock_mongo_client, self.mongodb_clients_repo
        )
        # Create root album (linked to config)
        self.root_album = self.albums_repo.create_album("", None)

        # 3. Build fake config file
        self.config_dir = tempfile.TemporaryDirectory()
        self.config_file_path = os.path.join(self.config_dir.name, "config.ini")
        with open(self.config_file_path, "w") as f:
            f.write(
                f"[{self.mongodb_client_id}]\n"
                + "type = mongodb_config\n"
                + "name = TestMongoDB\n"
                + "read_write_connection_string = mongodb://localhost:27017\n"
                + "read_only_connection_string = mongodb://localhost:27016\n"
                + "\n"
                + f"[{self.gphotos_client_id}]\n"
                + "type = gphotos_config\n"
                + "name = TestGPhotos\n"
                + "read_write_token = test_token\n"
                + "read_write_refresh_token = test_refresh_token\n"
                + "read_write_client_id = test_client_id\n"
                + "read_write_client_secret = test_client_secret\n"
                + "read_write_token_uri = https://oauth2.googleapis.com/token\n"
                + "\n"
                + f"[{ObjectId()}]\n"
                + "type = root_album\n"
                + f"client_id = {self.root_album.id.client_id}\n"
                + f"object_id = {self.root_album.id.object_id}\n"
                + "\n"
                + f"[{ObjectId()}]\n"
                + "type = vector_store_config\n"
                + "name = TestVectorStore\n"
                + "path = memory\n"
            )

        # 4. Apply global patches
        self.patchers = [
            patch.object(
                MongoDBClientsRepository,
                "build_from_config",
                return_value=self.mongodb_clients_repo,
            ),
            patch.object(
                GPhotosClientsRepository,
                "build_from_config",
                return_value=self.gphotos_clients_repo,
            ),
            patch(
                "photos_drive.cli.commands.clean.DistributedVectorStore",
                return_value=self.fake_vector_store,
            ),
            patch("magic.from_file", return_value="image/jpeg"),
        ]
        for patcher in self.patchers:
            patcher.start()

    def tearDown(self):
        for patcher in self.patchers:
            patcher.stop()
        self.config_dir.cleanup()

    def test_clean_orphaned_albums_items_map_cells_and_embeddings(self):
        # 1. Seed reachables
        reachable_album = self.albums_repo.create_album("Reachable", self.root_album.id)

        # 2. Seed orphaned data (unlinked from root BFS)
        self.albums_repo.create_album("Orphan", None)

        # Unreachable GPhotos item
        up = self.fake_gphotos_client.media_items().upload_photo("orph.jpg", "orph.jpg")
        res = self.fake_gphotos_client.media_items().add_uploaded_photos_to_gphotos(
            [up]
        )
        orph_g_id = res.newMediaItemResults[0].mediaItem.id

        # Reachable GPhotos item (metadata exists in DB linked to root)
        up_ok = self.fake_gphotos_client.media_items().upload_photo("ok.jpg", "ok.jpg")
        res_ok = self.fake_gphotos_client.media_items().add_uploaded_photos_to_gphotos(
            [up_ok]
        )
        ok_g_id = res_ok.newMediaItemResults[0].mediaItem.id

        ok_item = self.media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name="ok.jpg",
                file_hash=b"h1",
                location=MOCK_LOCATION,
                gphotos_client_id=self.gphotos_client_id,
                gphotos_media_item_id=ok_g_id,
                album_id=reachable_album.id,
                width=100,
                height=100,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/jpeg',
            )
        )
        self.map_cells_repo.add_media_item(ok_item)
        ok_emb = self.fake_vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=np.ones(8, dtype=np.float32),
                    media_item_id=ok_item.id,
                    date_taken=MOCK_DATE_TAKEN,
                )
            ]
        )[0]

        # Orphaned map cells & vector embedding for a non-existent media item
        orphan_media_id = MediaItemId(self.mongodb_client_id, ObjectId())
        self.map_cells_repo.add_media_item(
            MediaItem(
                id=orphan_media_id,
                file_name="ghost.jpg",
                file_hash=b"h2",
                location=MOCK_LOCATION,
                gphotos_client_id=self.gphotos_client_id,
                gphotos_media_item_id="ghost",
                album_id=reachable_album.id,
                width=100,
                height=100,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/jpeg',
            )
        )
        self.fake_vector_store.add_media_item_embeddings(
            [
                CreateMediaItemEmbeddingRequest(
                    embedding=np.ones(8, dtype=np.float32) * 2.0,
                    media_item_id=orphan_media_id,
                    date_taken=MOCK_DATE_TAKEN,
                )
            ]
        )

        runner = CliRunner()
        app = build_app()

        # Act
        result = runner.invoke(
            app,
            args=["clean", "--config-file", self.config_file_path],
            input="y\n",
        )

        # Assert
        self.assertEqual(result.exit_code, 0)
        self.assertIn("Cleanup success!", result.stdout)
        self.assertIn("Number of map cell media items deleted: 1", result.stdout)
        self.assertIn("Number of vector embeddings deleted: 1", result.stdout)

        # Verify orphaned album deleted
        self.assertEqual(
            self.mock_mongo_client["photos_drive"]["albums"].count_documents(
                {"name": "Orphan"}
            ),
            0,
        )
        # Verify reachable album kept
        self.assertEqual(
            self.mock_mongo_client["photos_drive"]["albums"].count_documents(
                {"name": "Reachable"}
            ),
            1,
        )

        # Verify orphaned map cells deleted and reachable kept
        self.assertSetEqual(self.map_cells_repo.get_all_media_item_ids(), {ok_item.id})

        # Verify orphaned embedding deleted and reachable kept
        self.assertEqual(
            self.fake_vector_store.get_all_embedding_media_item_ids(),
            {ok_emb.id: ok_item.id},
        )

        # Verify unreferenced GPhotos item moved to trash
        albums = self.fake_gphotos_client.albums().list_albums()
        trash_album = next(a for a in albums if a.title == "To delete")
        media_in_trash = self.fake_gphotos_client.media_items().search_for_media_items(
            trash_album.id
        )
        self.assertEqual(len(media_in_trash), 1)
        self.assertEqual(media_in_trash[0].id, orph_g_id)

    def test_clean_cancelled(self):
        # Seed unreachable album
        self.albums_repo.create_album("Orphan", None)

        runner = CliRunner()
        app = build_app()

        # Act
        result = runner.invoke(
            app,
            args=["clean", "--config-file", self.config_file_path],
            input="n\n",
        )

        # Assert
        self.assertEqual(result.exit_code, 0)
        self.assertIn("Operation cancelled.", result.stdout)
        # Album should still exist
        self.assertEqual(
            self.mock_mongo_client["photos_drive"]["albums"].count_documents(
                {"name": "Orphan"}
            ),
            1,
        )

    def test_clean_nothing_to_do(self):
        # Only reachable items
        reachable_album = self.albums_repo.create_album("Reachable", self.root_album.id)
        up = self.fake_gphotos_client.media_items().upload_photo("ok.jpg", "ok.jpg")
        res = self.fake_gphotos_client.media_items().add_uploaded_photos_to_gphotos(
            [up]
        )

        self.media_items_repo.create_media_item(
            CreateMediaItemRequest(
                file_name="ok.jpg",
                file_hash=b"h1",
                location=None,
                gphotos_client_id=self.gphotos_client_id,
                gphotos_media_item_id=res.newMediaItemResults[0].mediaItem.id,
                album_id=reachable_album.id,
                width=100,
                height=100,
                date_taken=MOCK_DATE_TAKEN,
                embedding_id=None,
                mime_type='image/jpeg',
            )
        )

        runner = CliRunner()
        app = build_app()

        # Act
        result = runner.invoke(
            app,
            args=["clean", "--config-file", self.config_file_path],
            input="y\n",
        )

        # Assert
        self.assertEqual(result.exit_code, 0)
        self.assertIn("Number of media items deleted: 0", result.stdout)
        self.assertIn("Number of albums deleted: 0", result.stdout)
        self.assertIn("Number of map cell media items deleted: 0", result.stdout)
        self.assertIn("Number of vector embeddings deleted: 0", result.stdout)
        self.assertIn("Number of Google Photos items trashed: 0", result.stdout)
