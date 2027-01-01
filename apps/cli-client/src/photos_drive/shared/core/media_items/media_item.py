from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from bson.objectid import ObjectId

from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.media_items.gps_location import GpsLocation
from photos_drive.shared.core.media_items.media_item_id import MediaItemId
from photos_drive.shared.features.llm.vector_stores.base_vector_store import (
    MediaItemEmbeddingId,
)


@dataclass(frozen=True)
class MediaItem:
    """
    Represents a media item in MongoDB.
    A media item represents either an image or a video and may be stored in
    Google Photos, Cloudinary, or both for multi-provider redundancy.

    Attributes:
        id (MediaItemId): The ID of the media item.
        file_name (str): The name of the media item.
        file_hash (bytes): The hash code of the media item, in bytes.
        location (Optional[GpsLocation]): The gps location of the media item, if it
            exists. Else none.
        gphotos_client_id (Optional[ObjectId]): The Google Photos client ID that it is
            saved under, if stored in Google Photos.
        gphotos_media_item_id (Optional[str]): The media item ID in Google Photos,
            if stored in Google Photos.
        album_id (AlbumId): The album ID that it belongs to.
        width: (int): The width of the image / video.
        height (int): The height of the image / video.
        date_taken (datetime): The date and time for when the image / video was taken.
        embedding_id (Optional[MediaItemEmbeddingId]): The ID referring to its embedding
            in the vector store.
        mime_type (str): The mime type of the media item.
        cloudinary_client_id (Optional[ObjectId]): The Cloudinary client ID that it is
            saved under, if stored in Cloudinary.
        cloudinary_media_item_id (Optional[str]): The media item ID in Cloudinary
            (`<resource_type>:<public_id>`), if stored in Cloudinary.
    """

    id: MediaItemId
    file_name: str
    file_hash: bytes
    location: Optional[GpsLocation]
    gphotos_client_id: Optional[ObjectId]
    gphotos_media_item_id: Optional[str]
    album_id: AlbumId
    width: int
    height: int
    date_taken: datetime
    embedding_id: Optional[MediaItemEmbeddingId]
    mime_type: str
    cloudinary_client_id: Optional[ObjectId] = None
    cloudinary_media_item_id: Optional[str] = None
