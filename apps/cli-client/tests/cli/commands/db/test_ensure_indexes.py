import unittest
from unittest.mock import patch

from bson import ObjectId
from typer.testing import CliRunner

from photos_drive.cli.app import build_app
from photos_drive.shared.core.albums.repository.mongodb import (
    PARENT_ALBUM_INDEX_NAME,
    PARENT_ALBUM_NAME_INDEX_NAME,
)
from photos_drive.shared.core.databases.mongodb import (
    MongoDBClientsRepository,
)
from photos_drive.shared.core.media_items.repository.mongodb import (
    ALBUM_DATE_INDEX_NAME,
    DATE_TAKEN_INDEX_NAME,
    LOCATION_INDEX_NAME,
)
from photos_drive.shared.core.testing import create_mock_mongo_client


class TestEnsureIndexes(unittest.TestCase):
    def setUp(self):
        self.client_id_1 = ObjectId("5f50c31e8a7d4b1c9c9b0b1a")
        self.client_id_2 = ObjectId("5f50c31e8a7d4b1c9c9b0b1b")
        self.mongo_client_1 = create_mock_mongo_client()
        self.mongo_client_2 = create_mock_mongo_client()

        self.clients_repo = MongoDBClientsRepository()
        self.clients_repo.add_mongodb_client(self.client_id_1, self.mongo_client_1)
        self.clients_repo.add_mongodb_client(self.client_id_2, self.mongo_client_2)

        self.mock_build_config = patch(
            "photos_drive.cli.commands.db.ensure_indexes.build_config_from_options"
        ).start()
        self.mock_build_clients = patch(
            "photos_drive.cli.commands.db.ensure_indexes."
            "MongoDBClientsRepository.build_from_config",
            return_value=self.clients_repo,
        ).start()

    def tearDown(self):
        patch.stopall()

    def test_ensure_indexes_creates_indexes_on_all_shards(self):
        runner = CliRunner()
        result = runner.invoke(
            build_app(),
            ["db", "ensure-indexes", "--config-file", "dummy.ini"],
        )

        self.assertIsNone(result.exception)
        self.assertEqual(result.exit_code, 0)
        self.assertIn("2 shard(s)", result.output)

        for client in (self.mongo_client_1, self.mongo_client_2):
            media_indexes = client["photos_drive"]["media_items"].index_information()
            self.assertIn(LOCATION_INDEX_NAME, media_indexes)
            self.assertIn(ALBUM_DATE_INDEX_NAME, media_indexes)
            self.assertIn(DATE_TAKEN_INDEX_NAME, media_indexes)

            album_indexes = client["photos_drive"]["albums"].index_information()
            self.assertIn(PARENT_ALBUM_INDEX_NAME, album_indexes)
            self.assertIn(PARENT_ALBUM_NAME_INDEX_NAME, album_indexes)
