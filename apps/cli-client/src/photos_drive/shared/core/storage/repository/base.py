from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Optional

from bson.objectid import ObjectId


@dataclass(frozen=True)
class StorageUploadRequest:
    """Represents a local photo or video file to upload to a storage repository."""

    file_path: str
    file_name: str
    file_size: int
    mime_type: str = "application/octet-stream"


@dataclass(frozen=True)
class UploadedStorageMediaItem:
    """
    Reference to a newly uploaded media item stored in one or more remote
    storage accounts (Google Photos, Cloudinary, etc.).
    """

    gphotos_client_id: Optional[ObjectId] = None
    gphotos_media_item_id: Optional[str] = None
    cloudinary_client_id: Optional[ObjectId] = None
    cloudinary_media_item_id: Optional[str] = None


@dataclass(frozen=True)
class StorageMediaItemKey:
    """Identifies a media item stored in a specific external storage account."""

    client_id: ObjectId
    object_id: str


class StorageRepository(ABC):
    """
    Higher-order repository interface for external photo/video blob storage.

    Concrete implementations (e.g., GPhotosStorageRepository) manage a single
    configured storage account, while UnionStorageRepository federates multiple
    repositories and load-balances uploads across them.
    """

    @abstractmethod
    def get_client_id(self) -> ObjectId:
        """Returns the storage client ObjectId for a single-account repository."""

    @abstractmethod
    def get_available_free_space(self) -> int:
        """Returns the remaining usable storage capacity in bytes."""

    @abstractmethod
    def upload_media_items(
        self,
        requests: list[StorageUploadRequest],
    ) -> list[UploadedStorageMediaItem]:
        """
        Uploads a batch of media items and returns their remote storage references
        in the same order as `requests`.
        """

    @abstractmethod
    def list_all_media_item_keys(
        self,
    ) -> tuple[set[StorageMediaItemKey], set[StorageMediaItemKey]]:
        """
        Lists remote media items for reconciliation/cleanup.

        Returns:
            tuple[set[StorageMediaItemKey], set[StorageMediaItemKey]]:
                (all_remote_keys, already_trashed_keys).
        """

    @abstractmethod
    def delete_or_trash_media_items(self, keys: list[StorageMediaItemKey]) -> None:
        """
        Deletes remote media items directly (if supported) or moves them to trash.
        """
