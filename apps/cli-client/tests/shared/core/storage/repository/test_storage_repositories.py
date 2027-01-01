from datetime import datetime, timezone
import unittest

from bson.objectid import ObjectId

from photos_drive.backup.backup_photos import PhotosBackup
from photos_drive.backup.processed_diffs import ProcessedDiff
from photos_drive.shared.core.albums.repository.mongodb import (
    MongoDBAlbumsRepository,
)
from photos_drive.shared.core.config.inmemory_config import InMemoryConfig
from photos_drive.shared.core.databases.mongodb import MongoDBClientsRepository
from photos_drive.shared.core.media_items.repository.mongodb import (
    MongoDBMediaItemsRepository,
)
from photos_drive.shared.core.storage.cloudinary.client import (
    CloudinaryClient,
    StorageQuota,
)
from photos_drive.shared.core.storage.gphotos.testing import (
    FakeGPhotosClient,
    FakeItemsRepository,
)
from photos_drive.shared.core.storage.repository.base import (
    StorageMediaItemKey,
    StorageUploadRequest,
)
from photos_drive.shared.core.storage.repository.cloudinary import (
    CloudinaryStorageRepository,
)
from photos_drive.shared.core.storage.repository.gphotos import (
    GPhotosStorageRepository,
)
from photos_drive.shared.core.storage.repository.union import (
    UnionStorageRepository,
)
from photos_drive.shared.core.testing import create_mock_mongo_client
from photos_drive.shared.features.llm.models.testing.fake_image_captions import (
    FAKE_CAPTIONS,
)
from photos_drive.shared.features.llm.models.testing.fake_image_embedder import (
    FAKE_EMBEDDING,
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
        self.uploaded_files: list[str] = []
        self.items: set[str] = set()
        self.deleted_ids: list[str] = []

    def get_storage_quota(self) -> StorageQuota:
        return StorageQuota(limit=self._limit, usage=self._usage)

    def upload_media(self, file_path: str, file_name: str, mime_type: str) -> str:
        prefix = "video" if mime_type.startswith("video/") else "image"
        item_id = f"{prefix}:pd_{file_name}"
        self.uploaded_files.append(file_name)
        self.items.add(item_id)
        return item_id

    def list_all_media_item_ids(self) -> list[str]:
        return list(self.items)

    def delete_media_items(self, media_item_ids: list[str]) -> None:
        self.deleted_ids.extend(media_item_ids)
        for item_id in media_item_ids:
            self.items.discard(item_id)


class TestStorageRepositories(unittest.TestCase):
    def test_gphotos_storage_repository_uploads_and_preserves_order(self):
        client_id = ObjectId()
        fake_items_repo = FakeItemsRepository()
        fake_client = FakeGPhotosClient(fake_items_repo, str(client_id), 5000)
        repo = GPhotosStorageRepository(client_id, fake_client)

        self.assertEqual(repo.get_client_id(), client_id)
        self.assertEqual(repo.get_available_free_space(), 5000)
        self.assertEqual(repo.upload_media_items([]), [])

        requests = [
            StorageUploadRequest("path/p1.jpg", "p1.jpg", 100, "image/jpeg"),
            StorageUploadRequest("path/p2.jpg", "p2.jpg", 200, "image/jpeg"),
        ]
        uploaded = repo.upload_media_items(requests)

        self.assertEqual(len(uploaded), 2)
        self.assertEqual(uploaded[0].gphotos_client_id, client_id)
        self.assertIsNone(uploaded[0].cloudinary_client_id)
        self.assertEqual(uploaded[1].gphotos_client_id, client_id)

        stored_by_id = {
            item.id: item.filename
            for item in fake_items_repo.search_for_media_items(client_id=str(client_id))
        }
        assert uploaded[0].gphotos_media_item_id is not None
        assert uploaded[1].gphotos_media_item_id is not None
        self.assertEqual(stored_by_id[uploaded[0].gphotos_media_item_id], "p1.jpg")
        self.assertEqual(stored_by_id[uploaded[1].gphotos_media_item_id], "p2.jpg")

    def test_cloudinary_storage_repository_uploads_lists_and_deletes(self):
        client_id = ObjectId()
        fake_client = FakeCloudinaryClient("Cloud 1", limit=10_000, usage=1_000)
        repo = CloudinaryStorageRepository(client_id, fake_client)

        self.assertEqual(repo.get_client_id(), client_id)
        self.assertEqual(repo.get_available_free_space(), 9_000)
        self.assertEqual(repo.upload_media_items([]), [])

        requests = [
            StorageUploadRequest("a.jpg", "a.jpg", 300, "image/jpeg"),
            StorageUploadRequest("b.mp4", "b.mp4", 400, "video/mp4"),
        ]
        uploaded = repo.upload_media_items(requests)

        self.assertEqual(len(uploaded), 2)
        self.assertEqual(uploaded[0].cloudinary_client_id, client_id)
        self.assertIsNone(uploaded[0].gphotos_client_id)
        self.assertEqual(uploaded[0].cloudinary_media_item_id, "image:pd_a.jpg")
        self.assertEqual(uploaded[1].cloudinary_media_item_id, "video:pd_b.mp4")

        all_keys, trashed_keys = repo.list_all_media_item_keys()
        self.assertEqual(len(all_keys), 2)
        self.assertEqual(trashed_keys, set())

        repo.delete_or_trash_media_items(
            [StorageMediaItemKey(client_id, "image:pd_a.jpg")]
        )
        self.assertEqual(fake_client.deleted_ids, ["image:pd_a.jpg"])

    def test_union_storage_repository_load_balances_across_providers(self):
        gphotos_id = ObjectId()
        cloudinary_id = ObjectId()
        gphotos_repo = GPhotosStorageRepository(
            gphotos_id,
            FakeGPhotosClient(FakeItemsRepository(), "gp@gmail.com", 600),
        )
        cloudinary_client = FakeCloudinaryClient("cld", limit=1000, usage=0)
        cloudinary_repo = CloudinaryStorageRepository(cloudinary_id, cloudinary_client)

        union_repo = UnionStorageRepository([gphotos_repo, cloudinary_repo])
        self.assertEqual(union_repo.get_available_free_space(), 1600)

        requests = [
            # Cloudinary (1000 > 600) -> Cloudinary (left: C=500, G=600)
            StorageUploadRequest("p1.jpg", "p1.jpg", 500, "image/jpeg"),
            # Google Photos (600 > 500) -> Google Photos (left: C=500, G=200)
            StorageUploadRequest("p2.jpg", "p2.jpg", 400, "image/jpeg"),
            # Cloudinary (500 > 200) -> Cloudinary (left: C=200, G=200)
            StorageUploadRequest("p3.jpg", "p3.jpg", 300, "image/jpeg"),
        ]
        uploaded = union_repo.upload_media_items(requests)

        self.assertEqual(len(uploaded), 3)
        self.assertEqual(uploaded[0].cloudinary_client_id, cloudinary_id)
        self.assertEqual(uploaded[1].gphotos_client_id, gphotos_id)
        self.assertEqual(uploaded[2].cloudinary_client_id, cloudinary_id)

    def test_union_storage_repository_raises_when_out_of_space(self):
        gphotos_repo = GPhotosStorageRepository(
            ObjectId(),
            FakeGPhotosClient(FakeItemsRepository(), "gp@gmail.com", 300),
        )
        cloudinary_repo = CloudinaryStorageRepository(
            ObjectId(), FakeCloudinaryClient("cld", limit=200, usage=0)
        )
        union_repo = UnionStorageRepository([gphotos_repo, cloudinary_repo])

        with self.assertRaisesRegex(
            ValueError, "Cannot allocate .* to any storage repository"
        ):
            union_repo.upload_media_items(
                [StorageUploadRequest("big.jpg", "big.jpg", 400, "image/jpeg")]
            )

    def test_union_storage_repository_routes_deletes_and_rejects_unknown_client(self):
        cloudinary_id = ObjectId()
        cloudinary_client = FakeCloudinaryClient("cld", limit=1000)
        cloudinary_client.items.add("image:pd_1")
        union_repo = UnionStorageRepository(
            [CloudinaryStorageRepository(cloudinary_id, cloudinary_client)]
        )

        all_keys, trashed_keys = union_repo.list_all_media_item_keys()
        self.assertEqual(all_keys, {StorageMediaItemKey(cloudinary_id, "image:pd_1")})
        self.assertEqual(trashed_keys, set())

        union_repo.delete_or_trash_media_items(list(all_keys))
        self.assertEqual(cloudinary_client.deleted_ids, ["image:pd_1"])

        with self.assertRaisesRegex(ValueError, "No storage repository found"):
            union_repo.delete_or_trash_media_items(
                [StorageMediaItemKey(ObjectId(), "image:pd_missing")]
            )

        with self.assertRaises(NotImplementedError):
            union_repo.get_client_id()


class TestPhotosBackupWithMultiProviderStorageRepository(unittest.TestCase):
    def test_backup_stores_mixed_provider_metadata_via_union_storage_repo(self):
        config = InMemoryConfig()
        mongo_client_id = ObjectId()
        mongo_client = create_mock_mongo_client(1000)
        mongo_clients_repo = MongoDBClientsRepository()
        mongo_clients_repo.add_mongodb_client(mongo_client_id, mongo_client)

        albums_repo = MongoDBAlbumsRepository(
            mongo_client_id, mongo_client, mongo_clients_repo
        )
        media_items_repo = MongoDBMediaItemsRepository(
            mongo_client_id, mongo_client, mongo_clients_repo
        )
        map_cells_repo = MongoDBMapCellsRepository(
            mongo_client_id, mongo_client, mongo_clients_repo
        )
        root_album = albums_repo.create_album("", None)
        config.set_root_album_id(root_album.id)

        gphotos_id = ObjectId()
        cloudinary_id = ObjectId()
        storage_repo = UnionStorageRepository(
            [
                GPhotosStorageRepository(
                    gphotos_id,
                    FakeGPhotosClient(FakeItemsRepository(), "gp@gmail.com", 500),
                ),
                CloudinaryStorageRepository(
                    cloudinary_id,
                    FakeCloudinaryClient("cld", limit=1000),
                ),
            ]
        )

        diffs = [
            ProcessedDiff(
                modifier="+",
                file_path="./2025/cloud.jpg",
                album_name="2025",
                file_name="cloud.jpg",
                file_size=600,
                file_hash=b"hash1",
                location=None,
                width=100,
                height=100,
                date_taken=datetime(2025, 1, 1, tzinfo=timezone.utc),
                mime_type="image/jpeg",
                captions=FAKE_CAPTIONS,
                embedding=FAKE_EMBEDDING,
            ),
            ProcessedDiff(
                modifier="+",
                file_path="./2025/gphoto.jpg",
                album_name="2025",
                file_name="gphoto.jpg",
                file_size=300,
                file_hash=b"hash2",
                location=None,
                width=100,
                height=100,
                date_taken=datetime(2025, 1, 2, tzinfo=timezone.utc),
                mime_type="image/jpeg",
                captions=FAKE_CAPTIONS,
                embedding=FAKE_EMBEDDING,
            ),
        ]

        backup = PhotosBackup(
            config,
            albums_repo,
            media_items_repo,
            map_cells_repo,
            FakeVectorStore(),
            storage_repo,
            mongo_clients_repo,
        )
        results = backup.backup(diffs)

        self.assertEqual(results.num_media_items_added, 2)
        items_by_name = {
            item.file_name: item for item in media_items_repo.get_all_media_items()
        }
        self.assertIsNone(items_by_name["cloud.jpg"].gphotos_client_id)
        self.assertEqual(items_by_name["cloud.jpg"].cloudinary_client_id, cloudinary_id)
        self.assertEqual(
            items_by_name["cloud.jpg"].cloudinary_media_item_id, "image:pd_cloud.jpg"
        )
        self.assertEqual(items_by_name["gphoto.jpg"].gphotos_client_id, gphotos_id)
        self.assertIsNone(items_by_name["gphoto.jpg"].cloudinary_client_id)
