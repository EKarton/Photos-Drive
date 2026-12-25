from typing import cast

from bson.objectid import ObjectId
import h3
from pymongo import MongoClient

from photos_drive.shared.core.albums.album_id import album_id_to_string
from photos_drive.shared.core.databases.mongodb import (
    MongoDBSessionsProvider,
)
from photos_drive.shared.core.media_items.media_item import MediaItem
from photos_drive.shared.core.media_items.media_item_id import (
    MediaItemId,
    media_item_id_to_string,
    parse_string_to_media_item_id,
)
from photos_drive.shared.features.maps.repository.base import MapCellsRepository
from photos_drive.shared.utils.mongodb.get_free_space import get_free_space

MAX_CELL_RESOLUTION = 15


class MongoDBMapCellsRepository(MapCellsRepository):
    """Implementation class for MapCellsRepository using a single MongoDB client."""

    def __init__(
        self,
        client_id: ObjectId,
        mongodb_client: MongoClient,
        mongodb_sessions_provider: MongoDBSessionsProvider,
    ):
        """
        Creates a MongoDBMapCellsRepository

        Args:
            client_id (ObjectId): The ID of the mongo db client that stores the tiles.
            mongodb_client (MongoClient): The MongoDB client.
            mongodb_sessions_provider (MongoDBSessionsProvider):
                A provider of MongoDB sessions.
        """
        self._client_id = client_id
        self._mongodb_sessions_provider = mongodb_sessions_provider
        self._mongodb_client = mongodb_client

    def get_client_id(self) -> ObjectId:
        return self._client_id

    def get_available_free_space(self) -> int:
        return get_free_space(self._mongodb_client)

    def add_media_item(self, media_item: MediaItem):
        if not media_item.location:
            raise ValueError(f"No gps location for media item {media_item}")

        cell_id = h3.latlng_to_cell(
            media_item.location.latitude,
            media_item.location.longitude,
            MAX_CELL_RESOLUTION,
        )
        cell_ids = set(
            cast(str, h3.cell_to_parent(cell_id, res))
            for res in range(0, MAX_CELL_RESOLUTION + 1)
        )

        session = self._mongodb_sessions_provider.get_session_for_client_id(
            self._client_id,
        )

        docs = [
            {
                "cell_id": cid,
                "album_id": album_id_to_string(media_item.album_id),
                "media_item_id": media_item_id_to_string(media_item.id),
                "date_taken": media_item.date_taken,
            }
            for cid in cell_ids
        ]

        self._mongodb_client["photos_drive"]["map_cells"].insert_many(
            docs,
            session=session,
        )

    def remove_media_item(self, media_item_id: MediaItemId):
        session = self._mongodb_sessions_provider.get_session_for_client_id(
            self._client_id,
        )
        self._mongodb_client["photos_drive"]["map_cells"].delete_many(
            filter={
                "media_item_id": media_item_id_to_string(media_item_id),
            },
            session=session,
        )

    def remove_many_media_items(self, media_item_ids: list[MediaItemId]):
        if len(media_item_ids) == 0:
            return

        session = self._mongodb_sessions_provider.get_session_for_client_id(
            self._client_id,
        )
        self._mongodb_client["photos_drive"]["map_cells"].delete_many(
            filter={
                "media_item_id": {
                    "$in": [media_item_id_to_string(id) for id in media_item_ids]
                },
            },
            session=session,
        )

    def get_all_media_item_ids(self) -> set[MediaItemId]:
        session = self._mongodb_sessions_provider.get_session_for_client_id(
            self._client_id,
        )
        cursor = self._mongodb_client["photos_drive"]["map_cells"].aggregate(
            [{"$group": {"_id": "$media_item_id"}}],
            session=session,
        )
        return {
            parse_string_to_media_item_id(doc["_id"])
            for doc in cursor
            if doc.get("_id") is not None
        }
