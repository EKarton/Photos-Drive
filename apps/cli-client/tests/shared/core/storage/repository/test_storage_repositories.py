import unittest

from bson.objectid import ObjectId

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
    create_union_storage_repository_from_clients,
)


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

    def test_create_union_storage_repository_from_clients_load_balances_providers(self):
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
