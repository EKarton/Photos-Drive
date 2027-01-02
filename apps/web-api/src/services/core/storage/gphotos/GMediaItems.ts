/**
 * Represents the metadata of a media item.
 * Follows the data model at:
 * https://developers.google.com/photos/library/reference/rest/v1/mediaItems#mediametadata.
 */
interface MediaMetadata {
  /**
   * Time when the media item was first created (not when it was uploaded to Google Photos).
   * A timestamp in RFC3339 UTC "Zulu" format, with nanosecond resolution.
   */
  creationTime?: string;
  /** Original width (in pixels) of the media item. May be null if unavailable. */
  width?: string;
  /** Original height (in pixels) of the media item. May be null if unavailable. */
  height?: string;
}

/**
 * Represents a media item in Google Photos.
 * Follows the data model at:
 * https://developers.google.com/photos/library/reference/rest/v1/mediaItems#MediaItem.
 */
export interface MediaItem {
  /** Identifier for the media item. */
  id: string;
  /** Description of the media item. */
  description?: string;
  /** Google Photos URL for the media item. */
  productUrl: string;
  /** URL to the media item's bytes. */
  baseUrl?: string;
  /** MIME type of the media item. */
  mimeType: string;
  /** Metadata related to the media item. */
  mediaMetadata: MediaMetadata;
  /** Filename of the media item. */
  filename: string;
}
