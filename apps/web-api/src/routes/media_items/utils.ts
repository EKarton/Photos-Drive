import { albumIdToString } from '../../services/core/albums/Albums';
import {
  mediaIdToString,
  MediaItem
} from '../../services/core/media_items/MediaItems';

/** Serializes a media item to a JSON object */
export function serializeMediaItem(mediaItem: MediaItem): object {
  const serialized: Record<string, unknown> = {
    id: mediaIdToString(mediaItem.id),
    fileName: mediaItem.file_name,
    location: mediaItem.location,
    albumId: albumIdToString(mediaItem.album_id),
    width: mediaItem.width,
    height: mediaItem.height,
    dateTaken: mediaItem.date_taken.toISOString(),
    mimeType: mediaItem.mime_type
  };

  if (mediaItem.gphotos_client_id && mediaItem.gphotos_media_item_id) {
    serialized['gPhotosMediaItemId'] =
      `${mediaItem.gphotos_client_id}:${mediaItem.gphotos_media_item_id}`;
  }
  if (mediaItem.cloudinary_client_id && mediaItem.cloudinary_media_item_id) {
    serialized['cloudinaryMediaItemId'] =
      `${mediaItem.cloudinary_client_id}:${mediaItem.cloudinary_media_item_id}`;
  }

  return serialized;
}
