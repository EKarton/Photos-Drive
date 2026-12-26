import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ForbiddenError,
  PhotosDriveApiError,
  PhotosDriveClient,
  UnauthorizedError,
  type MediaItem
} from './api/photosDriveClient.js';
import type { McpAuthAdapter, ToolAuthExtra } from './auth/mcpAuthAdapter.js';
import type { TextEmbedder } from './embeddings/textEmbedder.js';

export const SERVER_NAME = 'photos-drive-mcp';
export const SERVER_VERSION = '0.1.0';

const DEFAULT_THUMBNAIL_SIZE = 384;
const DEFAULT_MAX_INLINE_IMAGES = 5;

const SERVER_INSTRUCTIONS = [
  'Photos Drive MCP server lets you browse and search a user’s Photos Drive library.',
  'Authentication uses short-lived in-memory Google Sign-In tokens (no refresh tokens stored on disk).',
  'If any tool reports that sign-in is required, show the user the sign-in URL and ask them to finish signing in in their browser, then retry the original request once they confirm.',
  'Use `search_photos_by_text` for semantic visual queries (e.g. "sunset at the beach", "ramen in Tokyo", "dog playing in snow").',
  'Use `search_photos` for structured filtering by album, date range, or GPS coordinates/radius, and `list_albums` to discover album IDs first.',
  'Both search tools automatically return resized thumbnail images for top matches directly in the tool result — display these thumbnails to the user when presenting photo search results.',
  'Use `get_photo_image` when the user wants to view additional photos or a higher-resolution copy.'
].join(' ');

export interface PhotosDriveMcpDependencies {
  readonly authAdapter: McpAuthAdapter;
  readonly apiClient: PhotosDriveClient;
  readonly textEmbedder: TextEmbedder;
}

const albumIdSchema = z
  .string()
  .refine((v) => v === 'root' || /^[\w-]+:[\w-]+$/.test(v), {
    message: 'Must be "root" or "<clientId>:<objectId>"'
  });

const mediaItemIdSchema = z
  .string()
  .regex(/^[\w-]+:[\w-]+$/, 'Must be "<clientId>:<objectId>"');

/** Creates and configures the Photos Drive MCP server with all tools. */
export function createPhotosDriveMcpServer(
  deps: PhotosDriveMcpDependencies
): McpServer {
  const { authAdapter, apiClient, textEmbedder } = deps;

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS }
  );

  const withAuth = async (
    extra: ToolAuthExtra,
    action: (accessToken: string) => Promise<CallToolResult>
  ): Promise<CallToolResult> => {
    const resolved = await authAdapter.resolveToken(extra);
    if (!resolved.ok) {
      return resolved.response;
    }

    try {
      return await action(resolved.accessToken);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        return await authAdapter.handleUnauthorized();
      }

      if (error instanceof ForbiddenError) {
        return authAdapter.handleForbidden(error.message);
      }

      if (error instanceof PhotosDriveApiError) {
        return errorResult(
          `Photos Drive API error (HTTP ${error.status}): ${error.message}`
        );
      }

      return errorResult(
        `Unexpected error: ${(error as Error).message || String(error)}`
      );
    }
  };

  const fetchThumbnails = async (
    token: string,
    mediaItems: readonly MediaItem[],
    includeImages: boolean,
    maxImages: number
  ): Promise<{
    imageBlocks: Array<{ type: 'image'; data: string; mimeType: string }>;
    inlinedImages: Array<{
      index: number;
      mediaItemId: string;
      fileName: string;
      dateTaken?: string;
    }>;
  }> => {
    if (!includeImages || maxImages <= 0 || mediaItems.length === 0) {
      return { imageBlocks: [], inlinedImages: [] };
    }

    const targets = mediaItems.slice(0, maxImages);
    const settled = await Promise.allSettled(
      targets.map(async (item) => {
        const image = await apiClient.getMediaItemImage(token, item.id, {
          width: DEFAULT_THUMBNAIL_SIZE,
          height: DEFAULT_THUMBNAIL_SIZE
        });
        return { item, image };
      })
    );

    const imageBlocks: Array<{
      type: 'image';
      data: string;
      mimeType: string;
    }> = [];
    const inlinedImages: Array<{
      index: number;
      mediaItemId: string;
      fileName: string;
      dateTaken?: string;
    }> = [];

    for (const entry of settled) {
      if (entry.status === 'fulfilled') {
        const index = imageBlocks.length;
        imageBlocks.push({
          type: 'image',
          data: entry.value.image.base64Data,
          mimeType: entry.value.image.mimeType
        });
        inlinedImages.push({
          index,
          mediaItemId: entry.value.item.id,
          fileName: entry.value.item.fileName,
          dateTaken: entry.value.item.dateTaken
        });
      }
    }

    return { imageBlocks, inlinedImages };
  };

  authAdapter.registerTools(server);

  server.registerTool(
    'list_albums',
    {
      title: 'List Photos Drive albums',
      description:
        'Lists albums in Photos Drive. Pass parentAlbumId="root" to list top-level albums, or a specific album ID to list its sub-albums.',
      inputSchema: {
        parentAlbumId: albumIdSchema
          .optional()
          .describe(
            'Parent album ID ("root" or "<clientId>:<objectId>"). Omit to list albums across the library.'
          ),
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(25)
          .describe('Number of albums to return (1-50).'),
        pageToken: z
          .string()
          .optional()
          .describe('Pagination token from a previous list_albums call.'),
        sortBy: z.enum(['id', 'name']).optional().describe('Sort field.'),
        sortDir: z.enum(['asc', 'desc']).optional().describe('Sort direction.')
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true
      }
    },
    async (args, extra) =>
      withAuth(extra, async (token) => {
        const res = await apiClient.listAlbums(token, args);
        return jsonResult(res);
      })
  );

  server.registerTool(
    'get_album_details',
    {
      title: 'Get album details',
      description:
        'Fetches details for a specific album, including child album count and media item count.',
      inputSchema: {
        albumId: albumIdSchema.describe(
          'Album ID ("root" or "<clientId>:<objectId>").'
        )
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true
      }
    },
    async ({ albumId }, extra) =>
      withAuth(extra, async (token) => {
        const res = await apiClient.getAlbumDetails(token, albumId);
        return jsonResult(res);
      })
  );

  server.registerTool(
    'search_photos',
    {
      title: 'Search photos by metadata',
      description:
        'Searches Photos Drive by album (optionally recursive), date range, and/or GPS location radius. Returns matching metadata plus resized thumbnail images for top matches.',
      inputSchema: {
        albumId: albumIdSchema
          .optional()
          .describe(
            'Filter to a specific album ("root" or "<clientId>:<objectId>").'
          ),
        includeSubAlbums: z
          .boolean()
          .optional()
          .describe(
            'When albumId is set, include photos from nested sub-albums.'
          ),
        earliest: z
          .string()
          .datetime()
          .optional()
          .describe(
            'Earliest dateTaken (ISO-8601 UTC, e.g. "2025-05-01T00:00:00Z").'
          ),
        latest: z
          .string()
          .datetime()
          .optional()
          .describe(
            'Latest dateTaken (ISO-8601 UTC, e.g. "2025-05-31T23:59:59Z").'
          ),
        latitude: z
          .number()
          .min(-90)
          .max(90)
          .optional()
          .describe(
            'Center latitude for geo search (requires longitude and rangeMeters).'
          ),
        longitude: z
          .number()
          .min(-180)
          .max(180)
          .optional()
          .describe(
            'Center longitude for geo search (requires latitude and rangeMeters).'
          ),
        rangeMeters: z
          .number()
          .positive()
          .optional()
          .describe(
            'Radius in meters for geo search (requires latitude and longitude).'
          ),
        sortBy: z.enum(['id', 'date-taken']).optional().describe('Sort field.'),
        sortDir: z.enum(['asc', 'desc']).optional().describe('Sort direction.'),
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(25)
          .describe('Number of photos to return (1-50).'),
        pageToken: z
          .string()
          .optional()
          .describe('Pagination token from a previous search_photos call.'),
        includeImages: z
          .boolean()
          .default(true)
          .describe(
            'Include resized thumbnail images for top results directly in the tool response.'
          ),
        maxImages: z
          .number()
          .int()
          .min(0)
          .max(12)
          .default(DEFAULT_MAX_INLINE_IMAGES)
          .describe('Maximum number of thumbnail images to include (0-12).')
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true
      }
    },
    async (args, extra) => {
      const geoCount = [args.latitude, args.longitude, args.rangeMeters].filter(
        (v) => v !== undefined
      ).length;
      if (geoCount !== 0 && geoCount !== 3) {
        return errorResult(
          'latitude, longitude, and rangeMeters must all be provided together.'
        );
      }

      const { includeImages, maxImages, ...searchParams } = args;

      return withAuth(extra, async (token) => {
        const res = await apiClient.searchMediaItems(token, searchParams);
        const { imageBlocks, inlinedImages } = await fetchThumbnails(
          token,
          res.mediaItems,
          includeImages,
          maxImages
        );

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  mediaItems: res.mediaItems,
                  nextPageToken: res.nextPageToken,
                  inlinedImages
                },
                null,
                2
              )
            },
            ...imageBlocks
          ]
        };
      });
    }
  );

  server.registerTool(
    'search_photos_by_text',
    {
      title: 'Search photos by natural-language description',
      description:
        'Semantically searches Photos Drive using a local CLIP text encoder and vector search. Returns matching metadata plus resized thumbnail images for top matches.',
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(500)
          .describe(
            'Natural-language description of what appears in the photo.'
          ),
        earliestDateTaken: z
          .string()
          .datetime()
          .optional()
          .describe('Optional earliest dateTaken filter (ISO-8601 UTC).'),
        latestDateTaken: z
          .string()
          .datetime()
          .optional()
          .describe('Optional latest dateTaken filter (ISO-8601 UTC).'),
        withinMediaItemIds: z
          .array(mediaItemIdSchema)
          .max(500)
          .optional()
          .describe(
            'Optional list of media item IDs to restrict vector search to (e.g. from search_photos).'
          ),
        topK: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(15)
          .describe('Maximum number of matching photos to return (1-50).'),
        includeImages: z
          .boolean()
          .default(true)
          .describe(
            'Include resized thumbnail images for top results directly in the tool response.'
          ),
        maxImages: z
          .number()
          .int()
          .min(0)
          .max(12)
          .default(DEFAULT_MAX_INLINE_IMAGES)
          .describe('Maximum number of thumbnail images to include (0-12).')
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true
      }
    },
    async (
      {
        query,
        earliestDateTaken,
        latestDateTaken,
        withinMediaItemIds,
        topK,
        includeImages,
        maxImages
      },
      extra
    ) =>
      withAuth(extra, async (token) => {
        const queryEmbedding = await textEmbedder.embedText(query);
        const res = await apiClient.vectorSearchMediaItems(token, {
          queryEmbedding,
          earliestDateTaken,
          latestDateTaken,
          withinMediaItemIds,
          topK
        });
        const { imageBlocks, inlinedImages } = await fetchThumbnails(
          token,
          res.mediaItems,
          includeImages,
          maxImages
        );

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  query,
                  count: res.mediaItems.length,
                  inlinedImages,
                  mediaItems: res.mediaItems
                },
                null,
                2
              )
            },
            ...imageBlocks
          ]
        };
      })
  );

  server.registerTool(
    'get_photo_details',
    {
      title: 'Get photo details',
      description:
        'Fetches metadata for a single photo or video (fileName, dateTaken, dimensions, albumId, GPS location, mimeType).',
      inputSchema: {
        mediaItemId: mediaItemIdSchema.describe(
          'Media item ID ("<clientId>:<objectId>").'
        )
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true
      }
    },
    async ({ mediaItemId }, extra) =>
      withAuth(extra, async (token) => {
        const res = await apiClient.getMediaItemDetails(token, mediaItemId);
        return jsonResult(res);
      })
  );

  server.registerTool(
    'get_photo_image',
    {
      title: 'Fetch photo image',
      description:
        'Downloads a resized copy of a photo so you can inspect it visually and display it to the user. Keep width/height modest (default 800x800) to avoid oversized payloads.',
      inputSchema: {
        mediaItemId: mediaItemIdSchema.describe(
          'Media item ID ("<clientId>:<objectId>").'
        ),
        width: z
          .number()
          .int()
          .min(64)
          .max(2048)
          .default(800)
          .describe('Requested max width in pixels (64-2048).'),
        height: z
          .number()
          .int()
          .min(64)
          .max(2048)
          .default(800)
          .describe('Requested max height in pixels (64-2048).')
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true
      }
    },
    async ({ mediaItemId, width, height }, extra) =>
      withAuth(extra, async (token) => {
        const image = await apiClient.getMediaItemImage(token, mediaItemId, {
          width,
          height
        });
        return {
          content: [
            {
              type: 'image',
              data: image.base64Data,
              mimeType: image.mimeType
            }
          ]
        };
      })
  );

  return server;
}

function jsonResult(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
