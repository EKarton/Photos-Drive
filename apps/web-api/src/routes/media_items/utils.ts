import { albumIdToString } from '../../services/core/albums/Albums';
import {
  mediaIdToString,
  MediaItem
} from '../../services/core/media_items/MediaItems';

/** Serializes a media item to a JSON object */
export function serializeMediaItem(mediaItem: MediaItem): object {
  return {
    id: mediaIdToString(mediaItem.id),
    fileName: mediaItem.file_name,
    location: mediaItem.location,
    ...(mediaItem.gphotos_client_id && mediaItem.gphotos_media_item_id
      ? {
          gPhotosMediaItemId: `${mediaItem.gphotos_client_id}:${mediaItem.gphotos_media_item_id}`
        }
      : {}),
    ...(mediaItem.cloudinary_client_id && mediaItem.cloudinary_media_item_id
      ? {
          cloudinaryMediaItemId: `${mediaItem.cloudinary_client_id}:${mediaItem.cloudinary_media_item_id}`
        }
      : {}),
    albumId: albumIdToString(mediaItem.album_id),
    width: mediaItem.width,
    height: mediaItem.height,
    dateTaken: mediaItem.date_taken.toISOString(),
    mimeType: mediaItem.mime_type
  };
}
