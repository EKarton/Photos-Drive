from datetime import datetime
import os
import tempfile
from typing import Any, cast
import unittest
from unittest.mock import MagicMock, patch

from bson import ObjectId
from typer.testing import CliRunner

from photos_drive.cli.app import build_app
from photos_drive.shared.core.albums.album_id import album_id_to_string
from photos_drive.shared.core.albums.repository.mongodb import (
    MongoDBAlbumsRepository,
)
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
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
from photos_drive.shared.features.llm.models.testing.fake_image_captions import (
    FakeImageCaptions,
)
from photos_drive.shared.features.llm.models.testing.fake_image_embedder import (
    FakeImageEmbedder,
)
from photos_drive.shared.features.llm.vector_stores.testing.fake_vector_store import (
    FakeVectorStore,
)
from photos_drive.shared.utils.hashes.xxhash import compute_file_hash


class TestSyncCli(unittest.TestCase):
    def setUp(self):
        # 1. Set up mock MongoDB
        self.mongodb_client_id = ObjectId()
        self.mock_mongo_client = create_mock_mongo_client(
            1000 * 1024 * 1024
        )  # 1GB free
        self.mongodb_clients_repo = MongoDBClientsRepository()
        self.mongodb_clients_repo.add_mongodb_client(
            self.mongodb_client_id, self.mock_mongo_client
        )

        # 2. Set up fake Google Photos
        self.gphotos_client_id = ObjectId()
        self.fake_gitems_repo = FakeItemsRepository()
        self.fake_gphotos_client = FakeGPhotosClient(
            self.fake_gitems_repo, "test@gmail.com"
        )
        self.gphotos_clients_repo = GPhotosClientsRepository()
        self.gphotos_clients_repo.add_gphotos_client(
            self.gphotos_client_id, self.fake_gphotos_client
        )

        # 3. Initialize repositories for assertion support
        self.albums_repo = MongoDBAlbumsRepository(
            self.mongodb_client_id, self.mock_mongo_client, self.mongodb_clients_repo
        )
        self.media_items_repo = MongoDBMediaItemsRepository(
            self.mongodb_client_id, self.mock_mongo_client, self.mongodb_clients_repo
        )
        # Create root album
        self.root_album = self.albums_repo.create_album("", None)

        # 4. Build fake config file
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

        # 5. Apply patches
        self.exif_mock = MagicMock()
        self.exif_mock.__enter__.return_value = self.exif_mock
        self.exif_mock.get_tags.side_effect = lambda files, *args, **kwargs: [
            {"SourceFile": f} for f in files
        ]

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
                "photos_drive.cli.commands.sync.OpenCLIPImageEmbeddings",
                return_value=FakeImageEmbedder(),
            ),
            patch(
                "photos_drive.cli.commands.sync.BlipImageCaptions",
                return_value=FakeImageCaptions(),
            ),
            patch(
                "photos_drive.cli.commands.sync.DistributedVectorStore",
                return_value=FakeVectorStore(),
            ),
            patch("magic.from_file", return_value="image/jpeg"),
            patch("PIL.Image.open", return_value=MagicMock()),
            patch(
                "photos_drive.backup.processed_diffs.get_width_height_of_image",
                return_value=(800, 600),
            ),
            patch(
                "photos_drive.backup.processed_diffs.ExifToolHelper",
                return_value=self.exif_mock,
            ),
        ]
        for patcher in self.patchers:
            patcher.start()

    def tearDown(self):
        for patcher in self.patchers:
            patcher.stop()
        self.config_dir.cleanup()

    def test_sync_additions(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            # Create a local file that is NOT in MongoDB or GPhotos
            filename = "new_image.jpg"
            with open(filename, "wb") as f:
                f.write(b"new data")

            # Act
            result = runner.invoke(
                app,
                args=["sync", ".", "--config-file", self.config_file_path],
                input="y\n",
            )

            # Assert
            self.assertEqual(result.exit_code, 0)
            self.assertIn("Media items created: 1", result.stdout)

            # Verify MongoDB has the item
            media_items_coll = self.mock_mongo_client["photos_drive"]["media_items"]
            self.assertEqual(media_items_coll.count_documents({}), 1)
            self.assertEqual(
                cast(Any, media_items_coll.find_one())["file_name"], filename
            )

    def test_sync_deletions(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            # Seed MongoDB and GPhotos with an item that is NOT local
            filename = "gone_locally.jpg"

            # GPhotos seed
            up = self.fake_gphotos_client.media_items().upload_photo(filename, filename)
            res = self.fake_gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [up]
            )
            g_id = res.newMediaItemResults[0].mediaItem.id

            # MongoDB seed
            self.media_items_repo.create_media_item(
                CreateMediaItemRequest(
                    file_name=filename,
                    file_hash=b"h1",
                    location=None,
                    gphotos_client_id=self.gphotos_client_id,
                    gphotos_media_item_id=g_id,
                    album_id=self.root_album.id,
                    width=800,
                    height=600,
                    date_taken=datetime(2025, 1, 1),
                    embedding_id=None,
                    mime_type='image/jpeg',
                )
            )

            # Act
            result = runner.invoke(
                app,
                ["sync", ".", "--config-file", self.config_file_path],
                input="y\n",
            )

            # Assert
            self.assertEqual(result.exit_code, 0)
            self.assertIn("Media items deleted: 1", result.stdout)

            # Verify MongoDB is empty
            media_items_coll = self.mock_mongo_client["photos_drive"]["media_items"]
            self.assertEqual(media_items_coll.count_documents({}), 0)

    def test_sync_cancelled(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            filename = "new.jpg"
            with open(filename, "wb") as f:
                f.write(b"data")

            # Act
            result = runner.invoke(
                app,
                ["sync", ".", "--config-file", self.config_file_path],
                input="n\n",
            )

            # Assert
            self.assertEqual(result.exit_code, 0)
            self.assertIn("Operation cancelled.", result.stdout)

            # Verify MongoDB still empty
            media_items_coll = self.mock_mongo_client["photos_drive"]["media_items"]
            self.assertEqual(media_items_coll.count_documents({}), 0)

    def test_sync_subdirectory_into_root_is_idempotent(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            nested_dir = os.path.join("Test-photos", "Wallpapers-copy", "2023 (copy)")
            os.makedirs(nested_dir)
            root_photo = os.path.join("Test-photos", "root.jpg")
            nested_photo = os.path.join(nested_dir, "2023 Death Valley.jpeg")
            with open(root_photo, "wb") as f:
                f.write(b"root image data")
            with open(nested_photo, "wb") as f:
                f.write(b"death valley data")

            # First sync uploads ./Test-photos contents directly under remote root
            first_result = runner.invoke(
                app,
                args=["sync", "./Test-photos", "--config-file", self.config_file_path],
                input="y\n",
            )
            self.assertEqual(first_result.exit_code, 0, first_result.output)
            self.assertIn("Media items created: 2", first_result.stdout)

            albums = self.albums_repo.get_all_albums()
            album_names = {album.name for album in albums}
            self.assertEqual(album_names, {"", "Wallpapers-copy", "2023 (copy)"})

            media_items_by_name = {
                item.file_name: item
                for item in self.media_items_repo.get_all_media_items()
            }
            self.assertEqual(
                media_items_by_name["root.jpg"].album_id, self.root_album.id
            )
            leaf_album = next(a for a in albums if a.name == "2023 (copy)")
            self.assertEqual(
                media_items_by_name["2023 Death Valley.jpeg"].album_id, leaf_album.id
            )

            # Second sync with the exact same command reports no changes
            second_result = runner.invoke(
                app,
                args=["sync", "./Test-photos", "--config-file", self.config_file_path],
                input="n\n",
            )
            self.assertEqual(second_result.exit_code, 0, second_result.output)
            self.assertIn("No changes", second_result.stdout)
            self.assertEqual(len(self.media_items_repo.get_all_media_items()), 2)

    def test_sync_subdirectory_replaces_mismatched_remote_album_and_converges(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            nested_dir = os.path.join("Test-photos", "Wallpapers-copy", "2023 (copy)")
            os.makedirs(nested_dir)
            nested_photo = os.path.join(nested_dir, "2023 Death Valley.jpeg")
            with open(nested_photo, "wb") as f:
                f.write(b"death valley data")

            # Seed the broken pre-fix remote layout under root -> Test-photos -> ...
            test_photos_album = self.albums_repo.create_album(
                "Test-photos", self.root_album.id
            )
            wallpapers_album = self.albums_repo.create_album(
                "Wallpapers-copy", test_photos_album.id
            )
            y2023_album = self.albums_repo.create_album(
                "2023 (copy)", wallpapers_album.id
            )
            up = self.fake_gphotos_client.media_items().upload_photo(
                nested_photo, "2023 Death Valley.jpeg"
            )
            res = self.fake_gphotos_client.media_items().add_uploaded_photos_to_gphotos(
                [up]
            )
            self.media_items_repo.create_media_item(
                CreateMediaItemRequest(
                    file_name="2023 Death Valley.jpeg",
                    file_hash=compute_file_hash(nested_photo),
                    location=None,
                    gphotos_client_id=self.gphotos_client_id,
                    gphotos_media_item_id=res.newMediaItemResults[0].mediaItem.id,
                    album_id=y2023_album.id,
                    width=800,
                    height=600,
                    date_taken=datetime(2025, 1, 1),
                    embedding_id=None,
                    mime_type="image/jpeg",
                )
            )

            # First sync moves item out of Test-photos/... into Wallpapers-copy/...
            first_result = runner.invoke(
                app,
                args=["sync", "./Test-photos", "--config-file", self.config_file_path],
                input="y\n",
            )
            self.assertEqual(first_result.exit_code, 0, first_result.output)
            self.assertIn("Media items created: 1", first_result.stdout)
            self.assertIn("Media items deleted: 1", first_result.stdout)
            self.assertEqual(
                {album.name for album in self.albums_repo.get_all_albums()},
                {"", "Wallpapers-copy", "2023 (copy)"},
            )

            # Second sync converges with no changes
            second_result = runner.invoke(
                app,
                args=["sync", "./Test-photos", "--config-file", self.config_file_path],
                input="n\n",
            )
            self.assertEqual(second_result.exit_code, 0, second_result.output)
            self.assertIn("No changes", second_result.stdout)

    def test_sync_with_remote_albums_path_is_idempotent(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            archives_album = self.albums_repo.create_album(
                "Archives", self.root_album.id
            )
            sub_album = self.albums_repo.create_album("Sub", archives_album.id)

            nested_dir = os.path.join("LocalPhotos", "2025")
            os.makedirs(nested_dir)
            direct_photo = os.path.join("LocalPhotos", "direct.jpg")
            nested_photo = os.path.join(nested_dir, "nested.jpg")
            with open(direct_photo, "wb") as f:
                f.write(b"direct data")
            with open(nested_photo, "wb") as f:
                f.write(b"nested data")

            first_result = runner.invoke(
                app,
                args=[
                    "sync",
                    "./LocalPhotos",
                    "--remote-albums-path",
                    "Archives/Sub",
                    "--config-file",
                    self.config_file_path,
                ],
                input="y\n",
            )
            self.assertEqual(first_result.exit_code, 0, first_result.output)
            self.assertIn("Media items created: 2", first_result.stdout)

            albums = self.albums_repo.get_all_albums()
            self.assertEqual(
                {album.name for album in albums}, {"", "Archives", "Sub", "2025"}
            )
            album_2025 = next(a for a in albums if a.name == "2025")
            self.assertEqual(album_2025.parent_album_id, sub_album.id)

            media_items_by_name = {
                item.file_name: item
                for item in self.media_items_repo.get_all_media_items()
            }
            self.assertEqual(media_items_by_name["direct.jpg"].album_id, sub_album.id)
            self.assertEqual(media_items_by_name["nested.jpg"].album_id, album_2025.id)

            # Second sync reports no changes
            second_result = runner.invoke(
                app,
                args=[
                    "sync",
                    "./LocalPhotos/",
                    "--remote-albums-path",
                    "/Archives/Sub/",
                    "--config-file",
                    self.config_file_path,
                ],
                input="n\n",
            )
            self.assertEqual(second_result.exit_code, 0, second_result.output)
            self.assertIn("No changes", second_result.stdout)

    def test_sync_current_dir_with_subdirectories_is_idempotent(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            os.makedirs(os.path.join("Archives", "Photos", "2010"))
            os.makedirs(".hidden")
            with open("top.jpg", "wb") as f:
                f.write(b"top")
            with open(os.path.join("Archives", "Photos", "2010", "dog.jpg"), "wb") as f:
                f.write(b"dog")
            with open(os.path.join(".hidden", "secret.jpg"), "wb") as f:
                f.write(b"secret")

            first_result = runner.invoke(
                app,
                args=["sync", ".", "--config-file", self.config_file_path],
                input="y\n",
            )
            self.assertEqual(first_result.exit_code, 0, first_result.output)
            self.assertIn("Media items created: 3", first_result.stdout)
            self.assertEqual(
                {album.name for album in self.albums_repo.get_all_albums()},
                {"", "Archives", "Photos", "2010", ".hidden"},
            )

            # Second sync has no changes
            second_result = runner.invoke(
                app,
                args=["sync", ".", "--config-file", self.config_file_path],
                input="n\n",
            )
            self.assertEqual(second_result.exit_code, 0, second_result.output)
            self.assertIn("No changes", second_result.stdout)

            # Removing dot-prefixed file syncs deletion cleanly
            os.remove(os.path.join(".hidden", "secret.jpg"))
            delete_result = runner.invoke(
                app,
                args=["sync", ".", "--config-file", self.config_file_path],
                input="y\n",
            )
            self.assertEqual(delete_result.exit_code, 0, delete_result.output)
            self.assertIn("Media items deleted: 1", delete_result.stdout)
            self.assertEqual(
                {album.name for album in self.albums_repo.get_all_albums()},
                {"", "Archives", "Photos", "2010"},
            )
            media_items_coll = self.mock_mongo_client["photos_drive"]["media_items"]
            self.assertEqual(
                media_items_coll.count_documents(
                    {"album_id": album_id_to_string(self.root_album.id)}
                ),
                1,
            )

    def test_sync_absolute_local_dir_path_is_idempotent(self):
        runner = CliRunner()
        app = build_app()

        with runner.isolated_filesystem():
            with tempfile.TemporaryDirectory() as external_dir:
                nested_dir = os.path.join(external_dir, "2026")
                os.makedirs(nested_dir)
                with open(os.path.join(nested_dir, "bali.jpeg"), "wb") as f:
                    f.write(b"bali data")

                first_result = runner.invoke(
                    app,
                    args=[
                        "sync",
                        external_dir,
                        "--config-file",
                        self.config_file_path,
                    ],
                    input="y\n",
                )
                self.assertEqual(first_result.exit_code, 0, first_result.output)
                self.assertIn("Media items created: 1", first_result.stdout)
                self.assertEqual(
                    {album.name for album in self.albums_repo.get_all_albums()},
                    {"", "2026"},
                )

                second_result = runner.invoke(
                    app,
                    args=[
                        "sync",
                        external_dir,
                        "--config-file",
                        self.config_file_path,
                    ],
                    input="n\n",
                )
                self.assertEqual(second_result.exit_code, 0, second_result.output)
                self.assertIn("No changes", second_result.stdout)
