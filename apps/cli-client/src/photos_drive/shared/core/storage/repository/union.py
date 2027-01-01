from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Mapping

from bson.objectid import ObjectId
from typing_extensions import override

from photos_drive.shared.core.storage.cloudinary.clients_repository import (
    CloudinaryClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.repository.base import (
    StorageMediaItemKey,
    StorageRepository,
    StorageUploadRequest,
    UploadedStorageMediaItem,
)
from photos_drive.shared.core.storage.repository.cloudinary import (
    CloudinaryStorageRepository,
)
from photos_drive.shared.core.storage.repository.gphotos import (
    GPhotosStorageRepository,
)


class UnionStorageRepository(StorageRepository):
    """
    Federates multiple provider-specific StorageRepository instances (Google Photos,
    Cloudinary, etc.) and load-balances uploads across them by available free space.
    """

    def __init__(self, repositories: list[StorageRepository]):
        self._repositories = repositories
        self._client_id_to_repo: Mapping[ObjectId, StorageRepository] = {
            repo.get_client_id(): repo for repo in repositories
        }

    @override
    def get_client_id(self) -> ObjectId:
        raise NotImplementedError("Union repository does not have a single client ID")

    @override
    def get_available_free_space(self) -> int:
        return sum(repo.get_available_free_space() for repo in self._repositories)

    @override
    def upload_media_items(
        self,
        requests: list[StorageUploadRequest],
    ) -> list[UploadedStorageMediaItem]:
        if not requests:
            return []

        repo_assignments = self._assign_requests_to_repositories(requests)
        results: list[UploadedStorageMediaItem | None] = [None] * len(requests)

        for repo_idx, indexed_requests in repo_assignments.items():
            target_repo = self._repositories[repo_idx]
            sub_requests = [request for _, request in indexed_requests]
            uploaded_items = target_repo.upload_media_items(sub_requests)
            for (original_index, _), uploaded_item in zip(
                indexed_requests, uploaded_items
            ):
                results[original_index] = uploaded_item

        return [item for item in results if item is not None]

    @override
    def list_all_media_item_keys(
        self,
    ) -> tuple[set[StorageMediaItemKey], set[StorageMediaItemKey]]:
        if not self._repositories:
            return set(), set()

        all_keys: set[StorageMediaItemKey] = set()
        trashed_keys: set[StorageMediaItemKey] = set()
        with ThreadPoolExecutor() as executor:
            futures = [
                executor.submit(repo.list_all_media_item_keys)
                for repo in self._repositories
            ]
            for future in as_completed(futures):
                repo_all, repo_trashed = future.result()
                all_keys.update(repo_all)
                trashed_keys.update(repo_trashed)

        return all_keys, trashed_keys

    @override
    def delete_or_trash_media_items(self, keys: list[StorageMediaItemKey]) -> None:
        if not keys:
            return

        keys_by_client: dict[ObjectId, list[StorageMediaItemKey]] = defaultdict(list)
        for key in keys:
            if key.client_id not in self._client_id_to_repo:
                raise ValueError(f"No storage repository found for {key.client_id}")
            keys_by_client[key.client_id].append(key)

        with ThreadPoolExecutor() as executor:
            futures = [
                executor.submit(
                    self._client_id_to_repo[client_id].delete_or_trash_media_items,
                    client_keys,
                )
                for client_id, client_keys in keys_by_client.items()
            ]
            for future in as_completed(futures):
                future.result()

    def _assign_requests_to_repositories(
        self, requests: list[StorageUploadRequest]
    ) -> dict[int, list[tuple[int, StorageUploadRequest]]]:
        """
        Greedily balances upload requests across repositories by always picking
        the repository with the largest remaining usable capacity.
        """
        remaining_space = [
            repo.get_available_free_space() for repo in self._repositories
        ]
        assignments: dict[int, list[tuple[int, StorageUploadRequest]]] = defaultdict(
            list
        )

        for index, request in enumerate(requests):
            best_repo_idx = self._find_repository_with_most_space(
                remaining_space, request.file_size
            )
            if best_repo_idx is None:
                raise ValueError(
                    f"Cannot allocate {request.file_path} to any storage repository"
                )
            assignments[best_repo_idx].append((index, request))
            remaining_space[best_repo_idx] -= request.file_size

        return assignments

    def _find_repository_with_most_space(
        self, remaining_space: list[int], required_bytes: int
    ) -> int | None:
        best_idx: int | None = None
        best_space = float("-inf")
        for idx, space in enumerate(remaining_space):
            if space >= required_bytes and space > best_space:
                best_space = space
                best_idx = idx
        return best_idx


def create_union_storage_repository_from_clients(
    gphotos_clients_repo: GPhotosClientsRepository,
    cloudinary_clients_repo: CloudinaryClientsRepository,
) -> UnionStorageRepository:
    """
    Builds a UnionStorageRepository from configured Google Photos and Cloudinary
    client repositories.
    """
    repositories: list[StorageRepository] = [
        GPhotosStorageRepository(client_id, client)
        for client_id, client in gphotos_clients_repo.get_all_clients()
    ]
    repositories.extend(
        CloudinaryStorageRepository(client_id, client)
        for client_id, client in cloudinary_clients_repo.get_all_clients()
    )
    return UnionStorageRepository(repositories)


def create_union_storage_repository_from_gphotos_clients(
    gphotos_clients_repo: GPhotosClientsRepository,
) -> UnionStorageRepository:
    """Builds a UnionStorageRepository from a GPhotosClientsRepository."""
    return UnionStorageRepository(
        [
            GPhotosStorageRepository(client_id, client)
            for client_id, client in gphotos_clients_repo.get_all_clients()
        ]
    )
