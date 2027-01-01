from concurrent.futures import ThreadPoolExecutor, as_completed

from bson.objectid import ObjectId
from tqdm import tqdm
from typing_extensions import override

from photos_drive.shared.core.storage.gphotos.albums import Album as GAlbum
from photos_drive.shared.core.storage.gphotos.client import GPhotosClientV2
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

TRASH_ALBUM_TITLE = "To delete"
MAX_ALBUM_BATCH_SIZE = 50


class GPhotosStorageRepository(StorageRepository):
    """StorageRepository backed by a single Google Photos account."""

    def __init__(self, client_id: ObjectId, client: GPhotosClientV2):
        self._client_id = client_id
        self._client = client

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
        raw_items = self._client.media_items().get_all_media_items()
        all_keys = {
            StorageMediaItemKey(self._client_id, item.id, GPHOTOS_STORAGE_PROVIDER)
            for item in raw_items
        }
        trashed_keys = {
            StorageMediaItemKey(self._client_id, obj_id, GPHOTOS_STORAGE_PROVIDER)
            for obj_id in self._get_trashed_media_item_ids()
        }
        return all_keys, trashed_keys

    @override
    def delete_or_trash_media_items(self, keys: list[StorageMediaItemKey]) -> None:
        if not keys:
            return

        media_item_ids = [key.object_id for key in keys]
        trash_album = self._find_or_create_trash_album()
        for i in range(0, len(media_item_ids), MAX_ALBUM_BATCH_SIZE):
            chunk = media_item_ids[i : i + MAX_ALBUM_BATCH_SIZE]
            self._client.albums().add_photos_to_album(trash_album.id, chunk)

    def _upload_sequentially(
        self, requests: list[StorageUploadRequest]
    ) -> list[UploadedStorageMediaItem]:
        uploaded: list[UploadedStorageMediaItem] = []
        with tqdm(total=len(requests), desc="Uploading photos (Google Photos)") as pbar:
            for request in requests:
                upload_token = self._client.media_items().upload_photo_in_chunks(
                    request.file_path, request.file_name
                )
                media_item_id = self._finalize_upload_token(upload_token)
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
                    media_item_id = self._finalize_upload_token(upload_token)
                    results[index] = self._to_uploaded_item(media_item_id)
                    pbar.update(1)

        return [item for item in results if item is not None]

    def _upload_chunks(
        self, request: StorageUploadRequest, index: int
    ) -> tuple[str, int]:
        upload_token = self._client.media_items().upload_photo_in_chunks(
            request.file_path, request.file_name
        )
        return upload_token, index

    def _finalize_upload_token(self, upload_token: str) -> str:
        result = self._client.media_items().add_uploaded_photos_to_gphotos(
            [upload_token]
        )
        return result.newMediaItemResults[0].mediaItem.id

    def _to_uploaded_item(self, media_item_id: str) -> UploadedStorageMediaItem:
        return UploadedStorageMediaItem(
            storage_provider=GPHOTOS_STORAGE_PROVIDER,
            storage_client_id=self._client_id,
            storage_media_item_id=media_item_id,
        )

    def _get_trashed_media_item_ids(self) -> list[str]:
        trashed_ids: list[str] = []
        for album in self._client.albums().list_albums():
            if album.title == TRASH_ALBUM_TITLE:
                for item in self._client.media_items().search_for_media_items(
                    album_id=album.id
                ):
                    trashed_ids.append(item.id)
        return trashed_ids

    def _find_or_create_trash_album(self) -> GAlbum:
        for album in self._client.albums().list_albums():
            if album.title == TRASH_ALBUM_TITLE:
                return album
        return self._client.albums().create_album(TRASH_ALBUM_TITLE)
