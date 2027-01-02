import { z } from 'zod';

/** Maximum image size accepted by getMediaItemImage (5 MiB). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Allowed format for Photos Drive entity IDs (`clientId:objectId`). */
const ENTITY_ID_REGEX = /^[\w-]+:[\w-]+$/;

/** Thrown when the Photos Drive Web API returns an error status. */
export class PhotosDriveApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'PhotosDriveApiError';
    this.status = status;
  }
}

/** Thrown on HTTP 401 (missing, invalid, or expired JWT). */
export class UnauthorizedError extends PhotosDriveApiError {
  constructor(message: string = 'Access token expired or invalid') {
    super(401, message);
    this.name = 'UnauthorizedError';
  }
}

/** Thrown on HTTP 403 (signed-in Google account is not on the allow-list). */
export class ForbiddenError extends PhotosDriveApiError {
  constructor(
    message: string = 'Your Google account is not authorized to access this Photos Drive'
  ) {
    super(403, message);
    this.name = 'ForbiddenError';
  }
}

const albumSchema = z.object({
  id: z.string(),
  albumName: z.string(),
  parentAlbumId: z.string().nullable(),
  numChildAlbums: z.number(),
  numMediaItems: z.number()
});

export type Album = z.infer<typeof albumSchema>;

const listAlbumsResponseSchema = z.object({
  albums: z.array(albumSchema),
  nextPageToken: z.string().optional()
});

export type ListAlbumsResponse = z.infer<typeof listAlbumsResponseSchema>;

const mediaItemSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  location: z
    .object({
      latitude: z.number(),
      longitude: z.number()
    })
    .optional(),
  gPhotosMediaItemId: z.string().optional(),
  cloudinaryMediaItemId: z.string().optional(),
  albumId: z.string(),
  width: z.number(),
  height: z.number(),
  dateTaken: z.string(),
  mimeType: z.string()
});

export type MediaItem = z.infer<typeof mediaItemSchema>;

const searchMediaItemsResponseSchema = z.object({
  mediaItems: z.array(mediaItemSchema),
  nextPageToken: z.string().optional()
});

export type SearchMediaItemsResponse = z.infer<
  typeof searchMediaItemsResponseSchema
>;

const vectorSearchResponseSchema = z.object({
  mediaItems: z.array(mediaItemSchema)
});

export type VectorSearchResponse = z.infer<typeof vectorSearchResponseSchema>;

export interface ListAlbumsParams {
  parentAlbumId?: string;
  pageSize?: number;
  pageToken?: string;
  sortBy?: 'id' | 'name';
  sortDir?: 'asc' | 'desc';
}

export interface SearchMediaItemsParams {
  albumId?: string;
  includeSubAlbums?: boolean;
  earliest?: string;
  latest?: string;
  latitude?: number;
  longitude?: number;
  rangeMeters?: number;
  sortBy?: 'id' | 'date-taken';
  sortDir?: 'asc' | 'desc';
  pageSize?: number;
  pageToken?: string;
}

export interface VectorSearchParams {
  queryEmbedding: number[];
  earliestDateTaken?: string;
  latestDateTaken?: string;
  withinMediaItemIds?: string[];
  topK?: number;
}

export interface ImageResult {
  readonly base64Data: string;
  readonly mimeType: string;
}

/** Typed HTTP client for the Photos Drive Web API. */
export class PhotosDriveClient {
  private readonly apiUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(apiUrl: string, fetchFn: typeof fetch = fetch) {
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.fetchFn = fetchFn;
  }

  async listAlbums(
    accessToken: string,
    params: ListAlbumsParams = {}
  ): Promise<ListAlbumsResponse> {
    const query = new URLSearchParams();
    if (params.parentAlbumId !== undefined) {
      assertAlbumId(params.parentAlbumId);
      query.set('parentAlbumId', params.parentAlbumId);
    }
    if (params.pageSize !== undefined) {
      query.set('pageSize', String(params.pageSize));
    }
    if (params.pageToken !== undefined) {
      query.set('pageToken', params.pageToken);
    }
    if (params.sortBy !== undefined) {
      query.set('sortBy', params.sortBy);
    }
    if (params.sortDir !== undefined) {
      query.set('sortDir', params.sortDir);
    }

    const qs = query.toString();
    const data = await this.requestJson(
      accessToken,
      `/api/v1/albums${qs ? `?${qs}` : ''}`
    );
    return listAlbumsResponseSchema.parse(data);
  }

  async getAlbumDetails(accessToken: string, albumId: string): Promise<Album> {
    assertAlbumId(albumId);
    const data = await this.requestJson(
      accessToken,
      `/api/v1/albums/${encodeURIComponent(albumId)}`
    );
    return albumSchema.parse(data);
  }

  async searchMediaItems(
    accessToken: string,
    params: SearchMediaItemsParams = {}
  ): Promise<SearchMediaItemsResponse> {
    const query = new URLSearchParams();
    if (params.albumId !== undefined) {
      assertAlbumId(params.albumId);
      query.set('albumId', params.albumId);
    }
    if (params.includeSubAlbums !== undefined) {
      query.set('includeSubAlbums', String(params.includeSubAlbums));
    }
    if (params.earliest !== undefined) {
      query.set('earliest', params.earliest);
    }
    if (params.latest !== undefined) {
      query.set('latest', params.latest);
    }
    if (params.latitude !== undefined) {
      query.set('latitude', String(params.latitude));
    }
    if (params.longitude !== undefined) {
      query.set('longitude', String(params.longitude));
    }
    if (params.rangeMeters !== undefined) {
      query.set('range', String(params.rangeMeters));
    }
    if (params.sortBy !== undefined) {
      query.set('sortBy', params.sortBy);
    }
    if (params.sortDir !== undefined) {
      query.set('sortDir', params.sortDir);
    }
    if (params.pageSize !== undefined) {
      query.set('pageSize', String(params.pageSize));
    }
    if (params.pageToken !== undefined) {
      query.set('pageToken', params.pageToken);
    }

    const qs = query.toString();
    const data = await this.requestJson(
      accessToken,
      `/api/v1/media-items/search${qs ? `?${qs}` : ''}`
    );
    return searchMediaItemsResponseSchema.parse(data);
  }

  async vectorSearchMediaItems(
    accessToken: string,
    params: VectorSearchParams
  ): Promise<VectorSearchResponse> {
    const data = await this.requestJson(
      accessToken,
      '/api/v1/media-items/vector-search',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      }
    );
    return vectorSearchResponseSchema.parse(data);
  }

  async getMediaItemDetails(
    accessToken: string,
    mediaItemId: string
  ): Promise<MediaItem> {
    assertEntityId(mediaItemId, 'mediaItemId');
    const data = await this.requestJson(
      accessToken,
      `/api/v1/media-items/${encodeURIComponent(mediaItemId)}`
    );
    return mediaItemSchema.parse(data);
  }

  /**
   * Downloads a resized image for a media item. Handles redirects manually so
   * the Photos Drive Bearer JWT is NEVER forwarded to third-party image hosts.
   */
  async getMediaItemImage(
    accessToken: string,
    mediaItemId: string,
    options: { width: number; height: number }
  ): Promise<ImageResult> {
    assertEntityId(mediaItemId, 'mediaItemId');

    const query = new URLSearchParams({
      width: String(options.width),
      height: String(options.height)
    });
    const url = `${this.apiUrl}/api/v1/media-items/${encodeURIComponent(mediaItemId)}/image?${query.toString()}`;

    const firstRes = await this.fetchFn(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual'
    });

    let imageRes = firstRes;
    if (firstRes.status >= 300 && firstRes.status < 400) {
      const location = firstRes.headers.get('location');
      if (!location) {
        throw new PhotosDriveApiError(
          firstRes.status,
          'Image redirect did not include a Location header'
        );
      }

      const redirectUrl = new URL(location, this.apiUrl);
      const apiOrigin = new URL(this.apiUrl).origin;
      const isHttps = redirectUrl.protocol === 'https:';
      const isSameLocalOrigin =
        redirectUrl.origin === apiOrigin &&
        ['localhost', '127.0.0.1', '[::1]'].includes(redirectUrl.hostname);

      if (!isHttps && !isSameLocalOrigin) {
        throw new PhotosDriveApiError(
          502,
          'Refusing to follow non-HTTPS image redirect'
        );
      }

      // Deliberately omit Authorization header on the redirected image fetch.
      imageRes = await this.fetchFn(redirectUrl.toString(), {
        method: 'GET',
        redirect: 'follow'
      });
    }

    await throwIfError(imageRes);

    const contentType =
      imageRes.headers.get('content-type')?.split(';')[0]?.trim() || '';
    if (!contentType.startsWith('image/')) {
      throw new PhotosDriveApiError(
        502,
        `Expected an image response, got "${contentType || 'unknown'}"`
      );
    }

    const contentLength = Number(imageRes.headers.get('content-length') || '0');
    if (contentLength > MAX_IMAGE_BYTES) {
      throw new PhotosDriveApiError(
        413,
        `Image exceeds maximum allowed size (${MAX_IMAGE_BYTES} bytes)`
      );
    }

    const buffer = Buffer.from(await imageRes.arrayBuffer());
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      throw new PhotosDriveApiError(
        413,
        `Image exceeds maximum allowed size (${MAX_IMAGE_BYTES} bytes)`
      );
    }

    return {
      base64Data: buffer.toString('base64'),
      mimeType: contentType
    };
  }

  private async requestJson(
    accessToken: string,
    pathAndQuery: string,
    init: RequestInit = {}
  ): Promise<unknown> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);

    const res = await this.fetchFn(`${this.apiUrl}${pathAndQuery}`, {
      ...init,
      headers
    });

    await throwIfError(res);
    return await res.json();
  }
}

async function throwIfError(res: Response): Promise<void> {
  if (res.ok) {
    return;
  }

  let detail = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === 'string' && body.error.length > 0) {
      detail = body.error;
    }
  } catch {
    // Ignore non-JSON error bodies.
  }

  if (res.status === 401) {
    throw new UnauthorizedError(detail);
  }
  if (res.status === 403) {
    throw new ForbiddenError(detail);
  }
  throw new PhotosDriveApiError(res.status, detail);
}

function assertAlbumId(albumId: string): void {
  if (albumId === 'root') {
    return;
  }
  assertEntityId(albumId, 'albumId');
}

function assertEntityId(value: string, fieldName: string): void {
  if (!ENTITY_ID_REGEX.test(value)) {
    throw new Error(
      `Invalid ${fieldName}: "${value}". Expected format "<clientId>:<objectId>".`
    );
  }
}
