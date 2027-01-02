export interface MediaItemUrls {
  thumbnailUrl: string;
  fullUrl: string;
  downloadUrl: string;
}

export type GetMediaItemUrlsResponse = MediaItemUrls;

export interface RawMediaItem {
  id: string;
  fileName: string;
  hashCode: string;
  location?: GpsLocation;
  gPhotosMediaItemId?: string;
  cloudinaryMediaItemId?: string;
  urls?: MediaItemUrls;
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
  urls?: MediaItemUrls;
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
