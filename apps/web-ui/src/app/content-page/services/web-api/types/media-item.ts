export interface RawMediaItem {
  id: string;
  fileName: string;
  hashCode: string;
  location?: GpsLocation;
  gPhotosMediaItemId?: string;
  cloudinaryMediaItemId?: string;
  width: number;
  height: number;
  dateTaken: string;
  mimeType: string;
}

export type RawMediaItemDetailsApiResponse = RawMediaItem;

export interface MediaItem {
  id: string;
  fileName: string;
  hashCode: string;
  location?: GpsLocation;
  gPhotosMediaItemId?: string;
  cloudinaryMediaItemId?: string;
  width: number;
  height: number;
  dateTaken: Date;
  mimeType: string;
}

export type MediaItemDetailsApiResponse = MediaItem;

export interface GpsLocation {
  latitude: number;
  longitude: number;
}

/**
 * Resolves the remote storage media item ID for rendering, preferring
 * Cloudinary when both providers are present (locally signed, zero upstream API calls).
 */
export function getStorageMediaItemId(
  item: Pick<MediaItem, 'gPhotosMediaItemId' | 'cloudinaryMediaItemId'>,
): string {
  return item.cloudinaryMediaItemId ?? item.gPhotosMediaItemId ?? '';
}
