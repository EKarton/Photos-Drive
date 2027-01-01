from datetime import datetime, timezone
import unittest

from bson import ObjectId

from photos_drive.clean.clean_system import SystemCleaner
from photos_drive.shared.core.albums.repository.mongodb import (
    MongoDBAlbumsRepository,
)
from photos_drive.shared.core.config.inmemory_config import InMemoryConfig
from photos_drive.shared.core.databases.mongodb import MongoDBClientsRepository
from photos_drive.shared.core.media_items.repository.base import (
    CreateMediaItemRequest,
)
from photos_drive.shared.core.media_items.repository.mongodb import (
    MongoDBMediaItemsRepository,
)
from photos_drive.shared.core.storage.cloudinary.client import (
    CloudinaryClient,
    StorageQuota,
)
from photos_drive.shared.core.storage.cloudinary.clients_repository import (
    CloudinaryClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.testing import (
    FakeGPhotosClient,
    FakeItemsRepository,
)
from photos_drive.shared.core.storage.repository.base import StorageUploadRequest
from photos_drive.shared.core.storage.repository.union import (
    create_union_storage_repository_from_clients,
)
from photos_drive.shared.core.testing.mock_mongo_client import (
    create_mock_mongo_client,
)
from photos_drive.shared.features.llm.vector_stores.testing.fake_vector_store import (
    FakeVectorStore,
)
from photos_drive.shared.features.maps.repository.mongodb import (
    MongoDBMapCellsRepository,
)


class FakeCloudinaryClient(CloudinaryClient):
    def __init__(self, name: str, limit: int, usage: int = 0):
        super().__init__(
            name=name,
            cloud_name="fake_cloud",
            api_key="fake_key",
            api_secret="fake_secret",
        )
        self._limit = limit
        self._usage = usage
        self.items: set[str] = set()
        self.deleted_ids: list[str] = []

    def get_storage_quota(self) -> StorageQuota:
        return StorageQuota(limit=self._limit, usage=self._usage)

    def upload_media(self, file_path: str, file_name: str, mime_type: str) -> str:
        prefix = "video" if mime_type.startswith("video/") else "image"
        item_id = f"{prefix}:pd_{len(self.items) + 1}"
        self.items.add(item_id)
        return item_id

    def list_all_media_item_ids(self) -> list[str]:
        return list(self.items)

    def delete_media_items(self, media_item_ids: list[str]) -> None:
        self.deleted_ids.extend(media_item_ids)
        for item_id in media_item_ids:
            self.items.discard(item_id)


class TestMultiProviderStorageIntegration(unittest.TestCase):
    def test_union_storage_repository_load_balances_gphotos_and_cloudinary(self):
        gphotos_id = ObjectId()
        cloudinary_id = ObjectId()

        gphotos_repo = GPhotosClientsRepository()
        gphotos_repo.add_gphotos_client(
            gphotos_id, FakeGPhotosClient(FakeItemsRepository(), "gp", 500)
        )
        cloudinary_repo = CloudinaryClientsRepository()
        cloudinary_repo.add_cloudinary_client(
            cloudinary_id, FakeCloudinaryClient("cld", limit=2000, usage=0)
        )

        storage_repo = create_union_storage_repository_from_clients(
            gphotos_repo, cloudinary_repo
        )
        uploaded = storage_repo.upload_media_items(
            [
                StorageUploadRequest(
                    file_path="/tmp/a.jpg",
                    file_name="a.jpg",
                    file_size=800,
                    mime_type="image/jpeg",
                )
            ]
        )

        self.assertEqual(len(uploaded), 1)
        self.assertEqual(uploaded[0].cloudinary_client_id, cloudinary_id)
        self.assertIsNone(uploaded[0].gphotos_client_id)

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
