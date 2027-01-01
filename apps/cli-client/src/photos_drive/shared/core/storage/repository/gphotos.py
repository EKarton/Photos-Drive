from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Union

from bson.objectid import ObjectId
from tqdm import tqdm
from typing_extensions import override

from photos_drive.shared.core.storage.gphotos.client import GPhotosClientV2
from photos_drive.shared.core.storage.gphotos.storage_client_adapter import (
    GPhotosStorageClient,
)
from photos_drive.shared.core.storage.repository.base import (
    StorageMediaItemKey,
    StorageRepository,
    StorageUploadRequest,
    UploadedStorageMediaItem,
)
from photos_drive.shared.core.storage.types import (
    GPHOTOS_STORAGE_PROVIDER,
    StorageProvider,
)


class GPhotosStorageRepository(StorageRepository):
    """StorageRepository backed by a single Google Photos account."""

    def __init__(
        self,
        client_id: ObjectId,
        client: Union[GPhotosStorageClient, GPhotosClientV2],
    ):
        self._client_id = client_id
        self._client = (
            client
            if isinstance(client, GPhotosStorageClient)
            else GPhotosStorageClient(client)
        )

    @override
    def get_client_id(self) -> ObjectId:
        return self._client_id

    @override
    def get_provider(self) -> StorageProvider:
        return GPHOTOS_STORAGE_PROVIDER

    @override
    def get_available_free_space(self) -> int:
        quota = self._client.get_storage_quota()
        return quota.limit - quota.usage

    @override
    def upload_media_items(
        self,
        requests: list[StorageUploadRequest],
        parallelize: bool = False,
    ) -> list[UploadedStorageMediaItem]:
        if not requests:
            return []

        if parallelize:
            return self._upload_in_parallel(requests)
        return self._upload_sequentially(requests)

    @override
    def list_all_media_item_keys(
        self,
    ) -> tuple[set[StorageMediaItemKey], set[StorageMediaItemKey]]:
        all_ids, trashed_ids = self._client.list_all_media_item_ids()
        all_keys = {
            StorageMediaItemKey(self._client_id, obj_id, GPHOTOS_STORAGE_PROVIDER)
            for obj_id in all_ids
        }
        trashed_keys = {
            StorageMediaItemKey(self._client_id, obj_id, GPHOTOS_STORAGE_PROVIDER)
            for obj_id in trashed_ids
        }
        return all_keys, trashed_keys

    @override
    def delete_or_trash_media_items(self, keys: list[StorageMediaItemKey]) -> None:
        if not keys:
            return
        self._client.delete_or_trash_media_items([key.object_id for key in keys])

    def _upload_sequentially(
        self, requests: list[StorageUploadRequest]
    ) -> list[UploadedStorageMediaItem]:
        uploaded: list[UploadedStorageMediaItem] = []
        with tqdm(total=len(requests), desc="Uploading photos (Google Photos)") as pbar:
            for request in requests:
                media_item_id = self._client.upload_media(
                    request.file_path, request.file_name, request.mime_type
                )
                uploaded.append(self._to_uploaded_item(media_item_id))
                pbar.update(1)
        return uploaded

    def _upload_in_parallel(
        self, requests: list[StorageUploadRequest]
    ) -> list[UploadedStorageMediaItem]:
        results: list[UploadedStorageMediaItem | None] = [None] * len(requests)
        with ThreadPoolExecutor() as executor:
            futures = {
                executor.submit(self._upload_chunks, request, index): index
                for index, request in enumerate(requests)
            }
            with tqdm(
                total=len(requests), desc="Uploading photos (Google Photos)"
            ) as pbar:
                for future in as_completed(futures):
                    upload_token, index = future.result()
                    media_item_id = self._client.finalize_upload_token(upload_token)
                    results[index] = self._to_uploaded_item(media_item_id)
                    pbar.update(1)

        return [item for item in results if item is not None]

    def _upload_chunks(
        self, request: StorageUploadRequest, index: int
    ) -> tuple[str, int]:
        upload_token = self._client.upload_chunks_only(
            request.file_path, request.file_name
        )
        return upload_token, index

    def _to_uploaded_item(self, media_item_id: str) -> UploadedStorageMediaItem:
        return UploadedStorageMediaItem(
            storage_provider=GPHOTOS_STORAGE_PROVIDER,
            storage_client_id=self._client_id,
            storage_media_item_id=media_item_id,
        )
