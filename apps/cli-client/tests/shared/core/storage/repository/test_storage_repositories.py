from bson.objectid import ObjectId
from unittest_parametrize import ParametrizedTestCase, parametrize

from photos_drive.shared.core.storage.gphotos.testing import (
    FakeGPhotosClient,
    FakeItemsRepository,
)
from photos_drive.shared.core.storage.repository.base import (
    StorageMediaItemKey,
    StorageUploadRequest,
)
from photos_drive.shared.core.storage.repository.gphotos import (
    GPhotosStorageRepository,
)
from photos_drive.shared.core.storage.repository.union import (
    UnionStorageRepository,
)
from photos_drive.shared.core.storage.types import GPHOTOS_STORAGE_PROVIDER

parametrize_parallelize = parametrize("parallelize", [(False,), (True,)])


class TestStorageRepositories(ParametrizedTestCase):
    @parametrize_parallelize
    def test_gphotos_storage_repository_uploads_and_preserves_order(
        self, parallelize: bool
    ):
        client_id = ObjectId()
        fake_items_repo = FakeItemsRepository()
        fake_client = FakeGPhotosClient(fake_items_repo, str(client_id), 5000)
        repo = GPhotosStorageRepository(client_id, fake_client)

        self.assertEqual(repo.get_client_id(), client_id)
        self.assertEqual(repo.get_provider(), GPHOTOS_STORAGE_PROVIDER)
        self.assertEqual(repo.get_available_free_space(), 5000)
        self.assertEqual(repo.upload_media_items([], parallelize=parallelize), [])

        requests = [
            StorageUploadRequest("path/p1.jpg", "p1.jpg", 100, "image/jpeg"),
            StorageUploadRequest("path/p2.jpg", "p2.jpg", 200, "image/jpeg"),
        ]
        uploaded = repo.upload_media_items(requests, parallelize=parallelize)

        self.assertEqual(len(uploaded), 2)
        self.assertEqual(uploaded[0].storage_provider, GPHOTOS_STORAGE_PROVIDER)
        self.assertEqual(uploaded[0].storage_client_id, client_id)
        self.assertEqual(uploaded[1].storage_provider, GPHOTOS_STORAGE_PROVIDER)
        self.assertEqual(uploaded[1].storage_client_id, client_id)

        stored_by_id = {
            item.id: item.filename
            for item in fake_items_repo.search_for_media_items(client_id=str(client_id))
        }
        self.assertEqual(stored_by_id[uploaded[0].storage_media_item_id], "p1.jpg")
        self.assertEqual(stored_by_id[uploaded[1].storage_media_item_id], "p2.jpg")

    @parametrize_parallelize
    def test_union_storage_repository_load_balances_across_repositories(
        self, parallelize: bool
    ):
        repo_1_id = ObjectId()
        repo_2_id = ObjectId()
        repo_1 = GPhotosStorageRepository(
            repo_1_id,
            FakeGPhotosClient(FakeItemsRepository(), "gp1@gmail.com", 600),
        )
        repo_2 = GPhotosStorageRepository(
            repo_2_id,
            FakeGPhotosClient(FakeItemsRepository(), "gp2@gmail.com", 1000),
        )

        union_repo = UnionStorageRepository([repo_1, repo_2])
        self.assertEqual(union_repo.get_available_free_space(), 1600)

        requests = [
            # repo_2 (1000 > 600) -> repo_2 (left: r2=500, r1=600)
            StorageUploadRequest("p1.jpg", "p1.jpg", 500, "image/jpeg"),
            # repo_1 (600 > 500) -> repo_1 (left: r2=500, r1=200)
            StorageUploadRequest("p2.jpg", "p2.jpg", 400, "image/jpeg"),
            # repo_2 (500 > 200) -> repo_2 (left: r2=200, r1=200)
            StorageUploadRequest("p3.jpg", "p3.jpg", 300, "image/jpeg"),
        ]
        uploaded = union_repo.upload_media_items(requests, parallelize=parallelize)

        self.assertEqual(len(uploaded), 3)
        self.assertEqual(uploaded[0].storage_client_id, repo_2_id)
        self.assertEqual(uploaded[1].storage_client_id, repo_1_id)
        self.assertEqual(uploaded[2].storage_client_id, repo_2_id)

    def test_union_storage_repository_raises_when_out_of_space(self):
        repo_1 = GPhotosStorageRepository(
            ObjectId(),
            FakeGPhotosClient(FakeItemsRepository(), "gp1@gmail.com", 300),
        )
        repo_2 = GPhotosStorageRepository(
            ObjectId(),
            FakeGPhotosClient(FakeItemsRepository(), "gp2@gmail.com", 200),
        )
        union_repo = UnionStorageRepository([repo_1, repo_2])

        with self.assertRaisesRegex(
            ValueError, "Cannot allocate .* to any storage repository"
        ):
            union_repo.upload_media_items(
                [StorageUploadRequest("big.jpg", "big.jpg", 400, "image/jpeg")]
            )

    def test_union_storage_repository_lists_trashes_and_rejects_unknown_client(self):
        client_id = ObjectId()
        fake_items_repo = FakeItemsRepository()
        fake_client = FakeGPhotosClient(fake_items_repo, str(client_id), 1000)
        gphotos_repo = GPhotosStorageRepository(client_id, fake_client)
        union_repo = UnionStorageRepository([gphotos_repo])

        uploaded = union_repo.upload_media_items(
            [StorageUploadRequest("a.jpg", "a.jpg", 100, "image/jpeg")]
        )
        expected_key = StorageMediaItemKey(
            client_id, uploaded[0].storage_media_item_id, GPHOTOS_STORAGE_PROVIDER
        )

        all_keys, trashed_keys = union_repo.list_all_media_item_keys()
        self.assertEqual(all_keys, {expected_key})
        self.assertEqual(trashed_keys, set())

        union_repo.delete_or_trash_media_items([expected_key])
        _, trashed_after = union_repo.list_all_media_item_keys()
        self.assertEqual(trashed_after, {expected_key})

        with self.assertRaisesRegex(ValueError, "No storage repository found"):
            union_repo.delete_or_trash_media_items(
                [StorageMediaItemKey(ObjectId(), "missing", GPHOTOS_STORAGE_PROVIDER)]
            )

        with self.assertRaises(NotImplementedError):
            union_repo.get_client_id()
        with self.assertRaises(NotImplementedError):
            union_repo.get_provider()
