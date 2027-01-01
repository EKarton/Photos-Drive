import os
import tempfile
import unittest

from bson import ObjectId

from photos_drive.shared.core.config.config import (
    AddCloudinaryConfigRequest,
    UpdateCloudinaryConfigRequest,
)
from photos_drive.shared.core.config.config_from_file import ConfigFromFile
from photos_drive.shared.core.config.config_from_mongodb import ConfigFromMongoDb
from photos_drive.shared.core.config.inmemory_config import InMemoryConfig
from photos_drive.shared.core.storage.cloudinary.client import CloudinaryClient
from photos_drive.shared.core.storage.cloudinary.clients_repository import (
    CloudinaryClientsRepository,
)
from photos_drive.shared.core.testing.mock_mongo_client import (
    create_mock_mongo_client,
)


class TestCloudinaryClientsRepository(unittest.TestCase):
    def test_build_from_config_and_client_lookup(self):
        cfg = InMemoryConfig()
        added = cfg.add_cloudinary_config(
            AddCloudinaryConfigRequest(
                name="Primary Cloud",
                cloud_name="cloud_a",
                api_key="key_a",
                api_secret="sec_a",
                reserved_credits=4.5,
            )
        )

        repo = CloudinaryClientsRepository.build_from_config(cfg)
        all_clients = repo.get_all_clients()
        self.assertEqual(len(all_clients), 1)
        self.assertEqual(all_clients[0][0], added.id)

        client = repo.get_client_by_id(added.id)
        self.assertEqual(client.name(), "Primary Cloud")
        self.assertEqual(client.cloud_name(), "cloud_a")

        with self.assertRaisesRegex(ValueError, "already exists"):
            repo.add_cloudinary_client(
                added.id,
                CloudinaryClient("dup", "cloud_a", "key_a", "sec_a"),
            )

        with self.assertRaisesRegex(ValueError, "Cannot find Cloudinary client"):
            repo.get_client_by_id(ObjectId())

    def test_cloudinary_config_crud_across_all_config_backends(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            ini_path = os.path.join(tmpdir, "config.ini")
            backends = [
                InMemoryConfig(),
                ConfigFromMongoDb(create_mock_mongo_client(1000 * 1024 * 1024)),
                ConfigFromFile(ini_path),
            ]
            for cfg in backends:
                added = cfg.add_cloudinary_config(
                    AddCloudinaryConfigRequest(
                        name="Primary Cloud",
                        cloud_name="cloud_a",
                        api_key="key_a",
                        api_secret="sec_a",
                        reserved_credits=4.5,
                    )
                )
                self.assertEqual(added.name, "Primary Cloud")
                self.assertEqual(added.cloud_name, "cloud_a")
                self.assertEqual(added.reserved_credits, 4.5)

                fetched = cfg.get_cloudinary_config_by_id(added.id)
                self.assertEqual(fetched, added)
                self.assertEqual(cfg.get_cloudinary_configs(), [added])

                cfg.update_cloudinary_config(
                    UpdateCloudinaryConfigRequest(
                        id=added.id,
                        new_name="Renamed Cloud",
                        new_api_secret="sec_b",
                        new_reserved_credits=6.0,
                    )
                )
                updated = cfg.get_cloudinary_config_by_id(added.id)
                self.assertEqual(updated.name, "Renamed Cloud")
                self.assertEqual(updated.api_secret, "sec_b")
                self.assertEqual(updated.reserved_credits, 6.0)
