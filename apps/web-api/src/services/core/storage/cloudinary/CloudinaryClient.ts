import { createHash } from 'crypto';
import { StorageMediaItemDetails } from '../StorageMediaItem';

export type CloudinaryResourceType = 'image' | 'video';

export interface ParsedCloudinaryMediaItemId {
  resourceType: CloudinaryResourceType;
  publicId: string;
}

/**
 * Read-only client that generates locally signed Cloudinary `authenticated`
 * delivery URLs with zero upstream API calls.
 */
export class CloudinaryClient {
  private readonly name: string;
  private readonly cloudName: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;

  constructor(
    name: string,
    cloudName: string,
    apiKey: string,
    apiSecret: string
  ) {
    this.name = name;
    this.cloudName = cloudName;
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
  }

  public getName(): string {
    return this.name;
  }

  public getCloudName(): string {
    return this.cloudName;
  }

  public getApiKey(): string {
    return this.apiKey;
  }

  /**
   * Returns normalized thumbnail, full-view, and download URLs for an
   * authenticated Cloudinary image or video.
   */
  public getStorageMediaItemDetails(
    mediaItemId: string
  ): StorageMediaItemDetails {
    const { resourceType, publicId } = parseCloudinaryMediaItemId(mediaItemId);

    if (resourceType === 'video') {
      return {
        thumbnailUrl: this.buildSignedUrl(
          'video',
          'c_limit,f_jpg,h_512,q_auto,so_auto,w_512',
          `${publicId}.jpg`
        ),
        fullUrl: this.buildSignedUrl(
          'video',
          'f_mp4,q_auto',
          `${publicId}.mp4`
        ),
        downloadUrl: this.buildSignedUrl(
          'video',
          'f_mp4,fl_attachment,q_auto',
          `${publicId}.mp4`
        ),
        mimeType: 'video/mp4'
      };
    }

    return {
      thumbnailUrl: this.buildSignedUrl(
        'image',
        'c_limit,f_auto,h_512,q_auto,w_512',
        `${publicId}.jpg`
      ),
      fullUrl: this.buildSignedUrl('image', 'f_auto,q_auto', `${publicId}.jpg`),
      downloadUrl: this.buildSignedUrl(
        'image',
        'fl_attachment',
        `${publicId}.jpg`
      ),
      mimeType: 'image/jpeg'
    };
  }

  /**
   * Builds a signed JPEG image URL (or video poster frame) for `/media-items/:id/image`.
   */
  public getResizedImageUrl(
    mediaItemId: string,
    width?: number,
    height?: number
  ): string {
    const { resourceType, publicId } = parseCloudinaryMediaItemId(mediaItemId);
    const parts: string[] = [];

    if (width && height) {
      parts.push('c_limit', `h_${height}`);
    }
    parts.push('f_jpg', 'q_auto');
    if (resourceType === 'video') {
      parts.push('so_auto');
    }
    if (width && height) {
      parts.push(`w_${width}`);
    }

    return this.buildSignedUrl(
      resourceType,
      parts.join(','),
      `${publicId}.jpg`
    );
  }

  /**
   * Builds a signed authenticated delivery URL for a Cloudinary asset.
   */
  public buildSignedUrl(
    resourceType: CloudinaryResourceType,
    transformation: string,
    publicIdWithExt: string
  ): string {
    const pathToSign = transformation
      ? `${transformation}/${publicIdWithExt}`
      : publicIdWithExt;
    const signature = signCloudinaryDeliveryPath(pathToSign, this.apiSecret);
    return `https://res.cloudinary.com/${encodeURIComponent(this.cloudName)}/${resourceType}/authenticated/s--${signature}--/${pathToSign}`;
  }
}

/**
 * Parses a stored Cloudinary media item ID formatted as `<resourceType>:<publicId>`.
 */
export function parseCloudinaryMediaItemId(
  mediaItemId: string
): ParsedCloudinaryMediaItemId {
  const colonIdx = mediaItemId.indexOf(':');
  if (colonIdx === -1) {
    throw new Error(
      `Invalid Cloudinary media item ID '${mediaItemId}': expected '<resourceType>:<publicId>'`
    );
  }

  const resourceType = mediaItemId.slice(0, colonIdx);
  const publicId = mediaItemId.slice(colonIdx + 1);

  if ((resourceType !== 'image' && resourceType !== 'video') || !publicId) {
    throw new Error(
      `Invalid Cloudinary media item ID '${mediaItemId}': expected 'image:<publicId>' or 'video:<publicId>'`
    );
  }

  return { resourceType, publicId };
}

/**
 * Computes Cloudinary's 32-character URL-safe base64 SHA-256 long URL delivery
 * signature (`s--<sig>--`) for authenticated assets (`long_url_signature`).
 *
 * @param pathToSign The delivery path after the signature segment (e.g.
 *   `c_limit,w_512/pd_abc.jpg`).
 * @param apiSecret The Cloudinary API secret.
 */
export function signCloudinaryDeliveryPath(
  pathToSign: string,
  apiSecret: string
): string {
  return createHash('sha256')
    .update(`${pathToSign}${apiSecret}`)
    .digest('base64')
    .slice(0, 32)
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}
