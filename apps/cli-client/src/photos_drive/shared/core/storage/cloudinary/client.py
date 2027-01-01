from collections import defaultdict
from dataclasses import dataclass
import hashlib
import logging
import time
from typing import Any, Literal, Optional
import uuid

import backoff
import requests
from requests.exceptions import RequestException

from photos_drive.shared.core.storage.cloudinary.media_compressor import (
    prepare_media_for_cloudinary,
)

logger = logging.getLogger(__name__)

BYTES_PER_GIB = 1024**3
DEFAULT_RESERVED_CREDITS = 5.0
MAX_LIST_RESULTS_PER_PAGE = 500
MAX_DELETE_IDS_PER_CALL = 100
CLOUDINARY_DELIVERY_TYPE = "authenticated"
CLOUDINARY_RESOURCE_TYPES: tuple[Literal["image", "video"], ...] = ("image", "video")


@dataclass(frozen=True)
class StorageQuota:
    """Usable storage capacity and current consumption in bytes."""

    limit: int
    usage: int


@dataclass(frozen=True)
class CloudinaryUsage:
    """Usage snapshot returned by Cloudinary's Admin API `/usage` endpoint."""

    storage_bytes: int
    storage_credits: float
    bandwidth_credits: float
    transformations_credits: float
    credits_usage: float
    credits_limit: float


class CloudinaryClient:
    """Client for storing and managing authenticated media assets on Cloudinary."""

    def __init__(
        self,
        name: str,
        cloud_name: str,
        api_key: str,
        api_secret: str,
        reserved_credits: float = DEFAULT_RESERVED_CREDITS,
        session: Optional[requests.Session] = None,
    ):
        self._name = name
        self._cloud_name = cloud_name
        self._api_key = api_key
        self._api_secret = api_secret
        self._reserved_credits = reserved_credits
        self._session = session if session is not None else requests.Session()

    def name(self) -> str:
        return self._name

    def cloud_name(self) -> str:
        return self._cloud_name

    def reserved_credits(self) -> float:
        return self._reserved_credits

    def get_storage_quota(self) -> StorageQuota:
        """
        Computes usable storage quota in bytes while reserving credits for
        monthly viewing bandwidth and transformations.
        """
        usage = self.get_usage()
        non_storage_credits = usage.bandwidth_credits + usage.transformations_credits
        effective_reserve = max(self._reserved_credits, non_storage_credits)
        safe_storage_credits = max(0.0, usage.credits_limit - effective_reserve)
        safe_limit_bytes = int(safe_storage_credits * BYTES_PER_GIB)
        return StorageQuota(limit=safe_limit_bytes, usage=usage.storage_bytes)

    @backoff.on_exception(backoff.expo, RequestException, max_time=60)
    def get_usage(self) -> CloudinaryUsage:
        """Fetches account storage and credit usage from Cloudinary Admin API."""
        url = f"https://api.cloudinary.com/v1_1/{self._cloud_name}/usage"
        res = self._session.get(url, auth=(self._api_key, self._api_secret), timeout=30)
        res.raise_for_status()
        data = res.json()

        storage_block = data.get("storage", {})
        bandwidth_block = data.get("bandwidth", {})
        transforms_block = data.get("transformations", {})
        credits_block = data.get("credits", {})

        return CloudinaryUsage(
            storage_bytes=int(storage_block.get("usage", 0)),
            storage_credits=float(storage_block.get("credits_usage", 0.0)),
            bandwidth_credits=float(bandwidth_block.get("credits_usage", 0.0)),
            transformations_credits=float(transforms_block.get("credits_usage", 0.0)),
            credits_usage=float(credits_block.get("usage", 0.0)),
            credits_limit=float(credits_block.get("limit", 25.0)),
        )

    def upload_media(self, file_path: str, file_name: str, mime_type: str) -> str:
        """
        Compresses and uploads an image or video as an authenticated asset.

        Returns:
            str: Stored media item ID formatted as `<resource_type>:<public_id>`.
        """
        prepared = prepare_media_for_cloudinary(file_path, mime_type)
        try:
            public_id = f"pd_{uuid.uuid4().hex}"
            return self._upload_prepared_file(
                prepared.file_path,
                file_name,
                prepared.resource_type,
                public_id,
            )
        finally:
            prepared.cleanup()

    def list_all_media_item_ids(self) -> list[str]:
        """
        Paginates all authenticated images and videos in this Cloudinary account.
        """
        all_ids: list[str] = []
        for resource_type in CLOUDINARY_RESOURCE_TYPES:
            next_cursor: Optional[str] = None
            while True:
                data = self._list_resources_page(resource_type, next_cursor)
                for resource in data.get("resources", []):
                    public_id = resource["public_id"]
                    all_ids.append(f"{resource_type}:{public_id}")

                next_cursor = data.get("next_cursor")
                if not next_cursor:
                    break

        return all_ids

    def delete_media_items(self, media_item_ids: list[str]) -> None:
        """
        Permanently deletes authenticated assets from Cloudinary in batches of 100.
        """
        if not media_item_ids:
            return

        grouped: dict[Literal["image", "video"], list[str]] = defaultdict(list)
        for media_item_id in media_item_ids:
            resource_type, public_id = parse_cloudinary_media_item_id(media_item_id)
            grouped[resource_type].append(public_id)

        for resource_type, public_ids in grouped.items():
            for i in range(0, len(public_ids), MAX_DELETE_IDS_PER_CALL):
                chunk = public_ids[i : i + MAX_DELETE_IDS_PER_CALL]
                self._delete_resources_chunk(resource_type, chunk)

    @backoff.on_exception(backoff.expo, RequestException, max_time=60)
    def _upload_prepared_file(
        self,
        prepared_file_path: str,
        file_name: str,
        resource_type: Literal["image", "video"],
        public_id: str,
    ) -> str:
        timestamp = int(time.time())
        sign_params: dict[str, Any] = {
            "public_id": public_id,
            "timestamp": timestamp,
            "type": CLOUDINARY_DELIVERY_TYPE,
        }
        signature = sign_cloudinary_upload_params(sign_params, self._api_secret)

        url = (
            f"https://api.cloudinary.com/v1_1/{self._cloud_name}/{resource_type}/upload"
        )
        form_data: dict[str, Any] = {
            **sign_params,
            "api_key": self._api_key,
            "signature": signature,
        }
        with open(prepared_file_path, "rb") as file_obj:
            res = self._session.post(
                url,
                data=form_data,
                files={"file": (file_name, file_obj)},
                timeout=300,
            )
        res.raise_for_status()
        payload = res.json()
        returned_public_id = str(payload["public_id"])
        returned_resource_type = str(payload.get("resource_type", resource_type))
        return f"{returned_resource_type}:{returned_public_id}"

    @backoff.on_exception(backoff.expo, RequestException, max_time=60)
    def _list_resources_page(
        self,
        resource_type: Literal["image", "video"],
        next_cursor: Optional[str],
    ) -> dict[str, Any]:
        url = (
            f"https://api.cloudinary.com/v1_1/{self._cloud_name}"
            f"/resources/{resource_type}/{CLOUDINARY_DELIVERY_TYPE}"
        )
        params: dict[str, Any] = {"max_results": MAX_LIST_RESULTS_PER_PAGE}
        if next_cursor:
            params["next_cursor"] = next_cursor

        res = self._session.get(
            url,
            auth=(self._api_key, self._api_secret),
            params=params,
            timeout=30,
        )
        res.raise_for_status()
        return res.json()

    @backoff.on_exception(backoff.expo, RequestException, max_time=60)
    def _delete_resources_chunk(
        self,
        resource_type: Literal["image", "video"],
        public_ids: list[str],
    ) -> None:
        url = (
            f"https://api.cloudinary.com/v1_1/{self._cloud_name}"
            f"/resources/{resource_type}/{CLOUDINARY_DELIVERY_TYPE}"
        )
        res = self._session.delete(
            url,
            auth=(self._api_key, self._api_secret),
            json={"public_ids": public_ids, "invalidate": True},
            timeout=30,
        )
        res.raise_for_status()


def sign_cloudinary_upload_params(params: dict[str, Any], api_secret: str) -> str:
    """
    Computes Cloudinary's SHA-256 upload signature over sorted non-empty parameters.
    """
    filtered = {
        k: v
        for k, v in params.items()
        if v is not None and v != "" and k not in ("file", "api_key", "signature")
    }
    param_str = "&".join(f"{k}={filtered[k]}" for k in sorted(filtered.keys()))
    return hashlib.sha256((param_str + api_secret).encode("utf-8")).hexdigest()


def parse_cloudinary_media_item_id(
    media_item_id: str,
) -> tuple[Literal["image", "video"], str]:
    """
    Parses a stored Cloudinary media item ID (`<resource_type>:<public_id>`).
    """
    if ":" not in media_item_id:
        raise ValueError(
            f"Invalid Cloudinary media item ID '{media_item_id}': "
            "expected '<resource_type>:<public_id>'"
        )
    resource_type, public_id = media_item_id.split(":", 1)
    if resource_type not in ("image", "video") or not public_id:
        raise ValueError(
            f"Invalid Cloudinary media item ID '{media_item_id}': "
            "expected 'image:<publicId>' or 'video:<publicId>'"
        )
    if resource_type == "image":
        return "image", public_id
    return "video", public_id
