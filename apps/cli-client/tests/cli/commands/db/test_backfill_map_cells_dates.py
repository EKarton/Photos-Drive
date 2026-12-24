from datetime import datetime
import unittest
from unittest.mock import patch

from bson import ObjectId
from typer.testing import CliRunner

from photos_drive.cli.app import build_app
from photos_drive.shared.core.albums.album_id import AlbumId, album_id_to_string
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.media_items.media_item_id import (
    MediaItemId,
    media_item_id_to_string,
)
from photos_drive.shared.core.testing import create_mock_mongo_client


class TestBackfillMapCellsDates(unittest.TestCase):
    def setUp(self):
        self.client_id_1 = ObjectId("5f50c31e8a7d4b1c9c9b0b1a")
        self.client_id_2 = ObjectId("5f50c31e8a7d4b1c9c9b0b1b")
        self.mongo_client_1 = create_mock_mongo_client()
        self.mongo_client_2 = create_mock_mongo_client()

        self.clients_repo = MongoDBClientsRepository()
        self.clients_repo.add_mongodb_client(self.client_id_1, self.mongo_client_1)
        self.clients_repo.add_mongodb_client(self.client_id_2, self.mongo_client_2)

        self.album_id = AlbumId(self.client_id_1, ObjectId("5f50c31e8a7d4b1c9c9b0b1c"))
        self.media_item_1_obj_id = ObjectId("5f50c31e8a7d4b1c9c9b0b1d")
        self.media_item_2_obj_id = ObjectId("5f50c31e8a7d4b1c9c9b0b1e")
        self.media_item_1_id = MediaItemId(self.client_id_1, self.media_item_1_obj_id)
        self.media_item_2_id = MediaItemId(self.client_id_1, self.media_item_2_obj_id)

        self.date_1 = datetime(2025, 6, 15, 10, 0, 0)
        self.date_2 = datetime(2026, 2, 20, 18, 30, 0)

        # Insert media items into shard 1
        self.mongo_client_1["photos_drive"]["media_items"].insert_many(
            [
                {
                    "_id": self.media_item_1_obj_id,
                    "file_name": "photo1.jpg",
                    "file_hash": b"hash1",
                    "location": {
                        "type": "Point",
                        "coordinates": [-122.4194, 37.7749],
                    },
                    "gphotos_client_id": ObjectId(),
                    "gphotos_media_item_id": "g1",
                    "album_id": album_id_to_string(self.album_id),
                    "width": 1000,
                    "height": 800,
                    "date_taken": self.date_1,
                    "mime_type": "image/jpeg",
                },
                {
                    "_id": self.media_item_2_obj_id,
                    "file_name": "photo2.jpg",
                    "file_hash": b"hash2",
                    "location": {
                        "type": "Point",
                        "coordinates": [139.6917, 35.6895],
                    },
                    "gphotos_client_id": ObjectId(),
                    "gphotos_media_item_id": "g2",
                    "album_id": album_id_to_string(self.album_id),
                    "width": 1000,
                    "height": 800,
                    "date_taken": self.date_2,
                    "mime_type": "image/jpeg",
                },
            ]
        )

        # Insert map_cells on shard 2 (cross-shard!)
        self.mongo_client_2["photos_drive"]["map_cells"].insert_many(
            [
                {
                    "cell_id": "cell_a",
                    "album_id": album_id_to_string(self.album_id),
                    "media_item_id": media_item_id_to_string(self.media_item_1_id),
                },
                {
                    "cell_id": "cell_b",
                    "album_id": album_id_to_string(self.album_id),
                    "media_item_id": media_item_id_to_string(self.media_item_2_id),
                    "date_taken": datetime(2020, 1, 1, 0, 0, 0),
                },
            ]
        )

        self.mock_build_config = patch(
            "photos_drive.cli.commands.db.backfill_map_cells_dates."
            "build_config_from_options"
        ).start()
        self.mock_build_clients = patch(
            "photos_drive.cli.commands.db.backfill_map_cells_dates."
            "MongoDBClientsRepository.build_from_config",
            return_value=self.clients_repo,
        ).start()

    def tearDown(self):
        patch.stopall()

    def test_backfill_only_updates_missing_dates_by_default(self):
        runner = CliRunner()
        result = runner.invoke(
            build_app(),
            ["db", "backfill-map-cells-dates", "--config-file", "dummy.ini"],
        )

        self.assertIsNone(result.exception)
        self.assertEqual(result.exit_code, 0)

        cell_a = self.mongo_client_2["photos_drive"]["map_cells"].find_one(
            {"cell_id": "cell_a"}
        )
        cell_b = self.mongo_client_2["photos_drive"]["map_cells"].find_one(
            {"cell_id": "cell_b"}
        )
        assert cell_a is not None
        assert cell_b is not None
        self.assertEqual(cell_a["date_taken"], self.date_1)
        # Unchanged without --rewrite
        self.assertEqual(cell_b["date_taken"], datetime(2020, 1, 1, 0, 0, 0))

        # Compound index created on both shards
        indexes = self.mongo_client_2["photos_drive"]["map_cells"].index_information()
        self.assertTrue(
            any(
                info["key"] == [("cell_id", 1), ("date_taken", 1), ("album_id", 1)]
                for info in indexes.values()
            )
        )

    def test_backfill_with_rewrite_overwrites_existing_dates(self):
        runner = CliRunner()
        result = runner.invoke(
            build_app(),
            [
                "db",
                "backfill-map-cells-dates",
                "--config-file",
                "dummy.ini",
                "--rewrite",
            ],
        )

        self.assertIsNone(result.exception)
        self.assertEqual(result.exit_code, 0)

        cell_a = self.mongo_client_2["photos_drive"]["map_cells"].find_one(
            {"cell_id": "cell_a"}
        )
        cell_b = self.mongo_client_2["photos_drive"]["map_cells"].find_one(
            {"cell_id": "cell_b"}
        )
        assert cell_a is not None
        assert cell_b is not None
        self.assertEqual(cell_a["date_taken"], self.date_1)
        self.assertEqual(cell_b["date_taken"], self.date_2)
