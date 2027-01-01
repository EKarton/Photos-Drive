/** Provider-agnostic media details returned to Web UI for rendering. */
export interface StorageMediaItemDetails {
  /** Direct HTTPS URL for grid thumbnails and map markers (image or video poster). */
  thumbnailUrl: string;

  /** Direct HTTPS URL for full media viewing (image or browser-playable video). */
  fullUrl: string;

  /** Direct HTTPS URL for downloading the media item. */
  downloadUrl: string;

  /** MIME type of the media item (e.g. image/jpeg, video/mp4). */
  mimeType: string;

  /** Optional width in pixels if provided by storage metadata. */
  width?: number;

  /** Optional height in pixels if provided by storage metadata. */
  height?: number;
}
