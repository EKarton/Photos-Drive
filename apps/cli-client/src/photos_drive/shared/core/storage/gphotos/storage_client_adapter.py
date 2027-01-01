from typing_extensions import override

from photos_drive.shared.core.storage.base import StorageClient
from photos_drive.shared.core.storage.gphotos.albums import Album as GAlbum
from photos_drive.shared.core.storage.gphotos.client import GPhotosClientV2
from photos_drive.shared.core.storage.types import (
    GPHOTOS_STORAGE_PROVIDER,
    StorageProvider,
    StorageQuota,
)

TRASH_ALBUM_TITLE = "To delete"
MAX_ALBUM_BATCH_SIZE = 50


class GPhotosStorageClient(StorageClient):
    """Adapter exposing GPhotosClientV2 through the unified StorageClient interface."""

    def __init__(self, gphotos_client: GPhotosClientV2):
        self._client = gphotos_client

    @override
    def provider(self) -> StorageProvider:
        return GPHOTOS_STORAGE_PROVIDER

    @override
    def name(self) -> str:
        return self._client.name()

    @override
    def supports_direct_delete(self) -> bool:
        return False

    def raw_client(self) -> GPhotosClientV2:
        """Returns the underlying GPhotosClientV2 instance."""
        return self._client

    @override
    def get_storage_quota(self) -> StorageQuota:
        quota = self._client.get_storage_quota()
        return StorageQuota(limit=quota.limit, usage=quota.usage)

    @override
    def upload_media(self, file_path: str, file_name: str, mime_type: str) -> str:
        upload_token = self.upload_chunks_only(file_path, file_name)
        return self.finalize_upload_token(upload_token)

    def upload_chunks_only(self, file_path: str, file_name: str) -> str:
        """Uploads file bytes and returns a Google Photos upload token."""
        return self._client.media_items().upload_photo_in_chunks(file_path, file_name)

    def finalize_upload_token(self, upload_token: str) -> str:
        """Finalizes a Google Photos upload token on the main thread."""
        result = self._client.media_items().add_uploaded_photos_to_gphotos(
            [upload_token]
        )
        return result.newMediaItemResults[0].mediaItem.id

    @override
    def list_all_media_item_ids(self) -> tuple[list[str], list[str]]:
        raw_items = self._client.media_items().get_all_media_items()
        all_ids = [item.id for item in raw_items]
        trashed_ids = self._get_trashed_media_item_ids()
        return all_ids, trashed_ids

    @override
    def delete_or_trash_media_items(self, media_item_ids: list[str]) -> None:
        if not media_item_ids:
            return

        trash_album = self._find_or_create_trash_album()
        for i in range(0, len(media_item_ids), MAX_ALBUM_BATCH_SIZE):
            chunk = media_item_ids[i : i + MAX_ALBUM_BATCH_SIZE]
            self._client.albums().add_photos_to_album(trash_album.id, chunk)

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
