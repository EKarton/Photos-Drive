from photos_drive.shared.core.storage.cloudinary.client import (
    CloudinaryClient,
    StorageQuota,
)


class FakeCloudinaryClient(CloudinaryClient):
    """In-memory fake CloudinaryClient for unit and integration tests."""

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
