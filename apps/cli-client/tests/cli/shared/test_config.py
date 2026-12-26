import unittest
from unittest.mock import Mock, patch

from pymongo import MongoClient

from photos_drive.cli.shared.config import (
    build_config_from_options,
    build_lock_store_from_config,
    build_lock_store_from_options,
)
from photos_drive.shared.core.config.config_from_file import (
    ConfigFromFile,
)
from photos_drive.shared.core.config.config_from_mongodb import (
    ConfigFromMongoDb,
)
from photos_drive.shared.core.config.inmemory_config import InMemoryConfig
from photos_drive.shared.core.locks.distributed_lock_from_file import (
    DistributedLockFromFile,
)
from photos_drive.shared.core.locks.distributed_lock_from_mongodb import (
    DistributedLockFromMongoDb,
)
from photos_drive.shared.core.locks.inmemory_distributed_lock import (
    InMemoryDistributedLockStore,
)


class TestBuildConfigFromOptions(unittest.TestCase):

    def tearDown(self):
        patch.stopall()

    @patch.object(ConfigFromFile, '__init__', return_value=None)
    def test_build_config_from_file(self, mock_config_from_file):
        result = build_config_from_options(
            config_file="test_config.yaml", config_mongodb=None
        )

        self.assertIsNotNone(result)
        mock_config_from_file.assert_called_once_with("test_config.yaml")

    @patch.object(MongoClient, '__init__', return_value=None)
    @patch.object(MongoClient, '__new__', return_value=Mock(spec=MongoClient))
    @patch.object(ConfigFromMongoDb, '__init__', return_value=None)
    def test_build_config_from_mongodb(
        self, mock_config_from_mongodb, mock_mongo_client, _
    ):
        result = build_config_from_options(
            config_file=None, config_mongodb="mongodb://localhost:27017"
        )

        self.assertIsNotNone(result)
        mock_config_from_mongodb.assert_called_once()
        mock_mongo_client.assert_called_once_with(
            MongoClient, "mongodb://localhost:27017"
        )

    def test_build_config_no_options(self):
        with self.assertRaises(ValueError):
            build_config_from_options(config_file=None, config_mongodb=None)

    @patch.object(ConfigFromFile, '__init__', return_value=None)
    def test_build_config_both_options(self, mock_config_from_file):
        result = build_config_from_options(
            config_file="test_config.yaml",
            config_mongodb="mongodb://localhost:27017",
        )

        self.assertIsNotNone(result)
        mock_config_from_file.assert_called_once_with("test_config.yaml")

    def test_build_lock_store_from_config_file_mongodb_and_inmemory(self):
        mock_file_config = Mock(spec=ConfigFromFile)
        mock_file_config.get_config_file_path.return_value = "/tmp/test.ini"
        self.assertIsInstance(
            build_lock_store_from_config(mock_file_config), DistributedLockFromFile
        )

        mock_mongo_config = Mock(spec=ConfigFromMongoDb)
        mock_mongo_config.get_mongodb_client.return_value = Mock(spec=MongoClient)
        self.assertIsInstance(
            build_lock_store_from_config(mock_mongo_config), DistributedLockFromMongoDb
        )

        self.assertIsInstance(
            build_lock_store_from_config(InMemoryConfig()),
            InMemoryDistributedLockStore,
        )

    @patch.object(MongoClient, '__init__', return_value=None)
    @patch.object(MongoClient, '__new__', return_value=Mock(spec=MongoClient))
    def test_build_lock_store_from_options(self, mock_mongo_client, _):
        self.assertIsInstance(
            build_lock_store_from_options(config_file="test.ini", config_mongodb=None),
            DistributedLockFromFile,
        )
        self.assertIsInstance(
            build_lock_store_from_options(
                config_file=None, config_mongodb="mongodb://localhost:27017"
            ),
            DistributedLockFromMongoDb,
        )
        mock_mongo_client.assert_called_once_with(
            MongoClient, "mongodb://localhost:27017"
        )
        with self.assertRaises(ValueError):
            build_lock_store_from_options(config_file=None, config_mongodb=None)
