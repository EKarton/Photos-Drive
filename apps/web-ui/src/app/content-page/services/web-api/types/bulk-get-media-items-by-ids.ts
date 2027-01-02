import { MediaItem } from './media-item';

export interface BulkGetMediaItemsByIdsRequest {
  mediaItemIds: string[];
}

export interface BulkGetMediaItemsByIdsResponse {
  mediaItems: MediaItem[];
}
