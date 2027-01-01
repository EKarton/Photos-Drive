from abc import ABC, abstractmethod

from photos_drive.shared.core.storage.types import StorageProvider, StorageQuota


class StorageClient(ABC):
    """Provider-agnostic interface for external photo/video blob storage accounts."""

    @abstractmethod
    def provider(self) -> StorageProvider:
        """Returns the storage provider identifier ('gphotos' or 'cloudinary')."""

    @abstractmethod
    def name(self) -> str:
        """Returns the human-readable account name."""

    @abstractmethod
    def get_storage_quota(self) -> StorageQuota:
        """Returns usable storage limit and current usage in bytes."""

    @abstractmethod
    def upload_media(self, file_path: str, file_name: str, mime_type: str) -> str:
        """
        Uploads a local photo or video file and returns the provider's remote ID.
        """

    @abstractmethod
    def list_all_media_item_ids(self) -> tuple[list[str], list[str]]:
        """
        Lists remote media item IDs for cleanup/reconciliation.

        Returns:
            tuple[list[str], list[str]]: (all_remote_ids, already_trashed_ids).
        """

    @abstractmethod
    def delete_or_trash_media_items(self, media_item_ids: list[str]) -> None:
        """
        Deletes remote media items directly (if supported) or moves them to trash.
        """

    @abstractmethod
    def supports_direct_delete(self) -> bool:
        """
        Returns True if `delete_or_trash_media_items` permanently deletes items
        (e.g. Cloudinary), or False if it stages them in a trash album (e.g. GPhotos).
        """
