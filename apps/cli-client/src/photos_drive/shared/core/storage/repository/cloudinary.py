from bson.objectid import ObjectId
from tqdm import tqdm
from typing_extensions import override

from photos_drive.shared.core.storage.cloudinary.client import CloudinaryClient
from photos_drive.shared.core.storage.repository.base import (
    StorageMediaItemKey,
    StorageRepository,
    StorageUploadRequest,
    UploadedStorageMediaItem,
)


class CloudinaryStorageRepository(StorageRepository):
    """StorageRepository backed by a single Cloudinary account."""

    def __init__(self, client_id: ObjectId, client: CloudinaryClient):
        self._client_id = client_id
        self._client = client

    @override
    def get_client_id(self) -> ObjectId:
        return self._client_id

    @override
    def get_available_free_space(self) -> int:
        quota = self._client.get_storage_quota()
        return quota.limit - quota.usage

    @override
    def upload_media_items(
        self,
        requests: list[StorageUploadRequest],
    ) -> list[UploadedStorageMediaItem]:
        if not requests:
            return []

        uploaded: list[UploadedStorageMediaItem] = []
        with tqdm(total=len(requests), desc="Uploading photos (Cloudinary)") as pbar:
            for request in requests:
                media_item_id = self._client.upload_media(
                    request.file_path, request.file_name, request.mime_type
                )
                uploaded.append(
                    UploadedStorageMediaItem(
                        cloudinary_client_id=self._client_id,
                        cloudinary_media_item_id=media_item_id,
                    )
                )
                pbar.update(1)
        return uploaded

    @override
    def list_all_media_item_keys(
        self,
    ) -> tuple[set[StorageMediaItemKey], set[StorageMediaItemKey]]:
        all_ids = self._client.list_all_media_item_ids()
        all_keys = {StorageMediaItemKey(self._client_id, obj_id) for obj_id in all_ids}
        return all_keys, set()

    @override
    def delete_or_trash_media_items(self, keys: list[StorageMediaItemKey]) -> None:
        if not keys:
            return
        self._client.delete_media_items([key.object_id for key in keys])
