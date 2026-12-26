import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ForbiddenError,
  PhotosDriveApiError,
  PhotosDriveClient,
  UnauthorizedError
} from './api/photosDriveClient.js';
import type { Clock } from './auth/clock.js';
import { SessionManager, SignInRequiredResult } from './auth/sessionManager.js';
import type { TextEmbedder } from './embeddings/textEmbedder.js';

export const SERVER_NAME = 'photos-drive-mcp';
export const SERVER_VERSION = '0.1.0';

const SERVER_INSTRUCTIONS = [
  'Photos Drive MCP server lets you browse and search a user’s Photos Drive library.',
  'Authentication uses short-lived in-memory Google Sign-In tokens (no refresh tokens stored on disk).',
  'If any tool reports that sign-in is required, show the user the sign-in URL and ask them to finish signing in in their browser, then retry the original request once they confirm.',
  'Use `search_photos_by_text` for semantic visual queries (e.g. "sunset at the beach", "ramen in Tokyo", "dog playing in snow").',
  'Use `search_photos` for structured filtering by album, date range, or GPS coordinates/radius, and `list_albums` to discover album IDs first.',
  'Use `get_photo_image` when the user wants to view or visually inspect specific photos from search results.'
].join(' ');

export interface LocalMcpAuth {
  readonly mode: 'local';
  readonly sessionManager: SessionManager;
}

export interface HostedMcpAuth {
  readonly mode: 'hosted';
  readonly apiUrl: string;
  readonly clock: Clock;
}

export type PhotosDriveMcpAuth = LocalMcpAuth | HostedMcpAuth;

export interface PhotosDriveMcpDependencies {
  readonly auth: PhotosDriveMcpAuth;
  readonly apiClient: PhotosDriveClient;
  readonly textEmbedder: TextEmbedder;
}

interface ToolHandlerExtra {
  readonly authInfo?: AuthInfo;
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
  const { auth, apiClient, textEmbedder } = deps;

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS }
  );

  const formatSignInPrompt = (
    sessionManager: SessionManager,
    result: SignInRequiredResult,
    prefix: string
  ): CallToolResult => {
    const lines = [prefix];
    if (result.browserOpened) {
      lines.push(
        'A browser window was opened for Google Sign-In. If it did not appear, open this link:'
      );
    } else {
      lines.push('Open this link in your browser to sign in with Google:');
    }
    lines.push(result.authorizeUrl);
    lines.push(
      'After completing sign-in in your browser, retry your request. Your session stays in memory only and expires automatically.'
    );

    const lastError = sessionManager.getLastLoginError();
    if (lastError) {
      lines.push(`Previous sign-in attempt note: ${lastError}`);
    }

    return {
      content: [{ type: 'text', text: lines.join('\n\n') }]
    };
  };

  const withAuth = async (
    extra: ToolHandlerExtra,
    action: (accessToken: string) => Promise<CallToolResult>
  ): Promise<CallToolResult> => {
    let token: string | null;

    if (auth.mode === 'local') {
      token = auth.sessionManager.getAccessToken();
      if (!token) {
        const signIn = await auth.sessionManager.beginSignIn();
        if (signIn.status === 'sign_in_required') {
          return formatSignInPrompt(
            auth.sessionManager,
            signIn,
            'Sign-in to Photos Drive is required before running this request.'
          );
        }
        token = auth.sessionManager.getAccessToken()!;
      }
    } else {
      token = extra.authInfo?.token ?? null;
      if (!token) {
        return errorResult(
          'Authentication required. Please sign in to Photos Drive via OAuth.'
        );
      }
    }

    try {
      return await action(token);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        if (auth.mode === 'local') {
          auth.sessionManager.clearSession();
          const signIn = await auth.sessionManager.beginSignIn();
          if (signIn.status === 'sign_in_required') {
            return formatSignInPrompt(
              auth.sessionManager,
              signIn,
              'Your Photos Drive session has expired and you have been signed out.'
            );
          }
        }
        return errorResult(
          'Your Photos Drive session has expired. Please sign in again.'
        );
      }

      if (error instanceof ForbiddenError) {
        if (auth.mode === 'local') {
          auth.sessionManager.clearSession();
        }
        return errorResult(
          `${error.message}. Your session was cleared; sign in with an authorized Google account.`
        );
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

  if (auth.mode === 'local') {
    const { sessionManager } = auth;

    server.registerTool(
      'sign_in',
      {
        title: 'Sign in to Photos Drive',
        description:
          'Starts a secure browser Google Sign-In flow (PKCE) for Photos Drive and returns the sign-in URL immediately without blocking.',
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
          openWorldHint: true
        }
      },
      async () => {
        const result = await sessionManager.beginSignIn();
        if (result.status === 'already_signed_in') {
          return textResult(
            `Already signed in to Photos Drive (session expires at ${result.expiresAt}, ~${Math.ceil(result.remainingSeconds / 60)} min remaining).`
          );
        }
        return formatSignInPrompt(
          sessionManager,
          result,
          'Google Sign-In started.'
        );
      }
    );

    server.registerTool(
      'auth_status',
      {
        title: 'Check Photos Drive auth status',
        description:
          'Checks whether you are currently signed in to Photos Drive and how much time remains before automatic sign-out.',
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async () => jsonResult(sessionManager.getStatus())
    );

    server.registerTool(
      'sign_out',
      {
        title: 'Sign out of Photos Drive',
        description:
          'Immediately clears your in-memory Photos Drive session and cancels any pending sign-in.',
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async () => {
        sessionManager.signOut();
        return textResult('Signed out of Photos Drive.');
      }
    );
  } else {
    server.registerTool(
      'auth_status',
      {
        title: 'Check Photos Drive auth status',
        description:
          'Checks whether you are currently signed in to Photos Drive and how much time remains before automatic sign-out.',
        annotations: {
          readOnlyHint: true,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      async (extra) => {
        const authInfo = extra.authInfo;
        if (!authInfo?.token) {
          return jsonResult({ signedIn: false, apiUrl: auth.apiUrl });
        }

        const expiresAtMs = authInfo.expiresAt
          ? authInfo.expiresAt * 1000
          : undefined;
        return jsonResult({
          signedIn: true,
          apiUrl: auth.apiUrl,
          expiresAt: expiresAtMs
            ? new Date(expiresAtMs).toISOString()
            : undefined,
          remainingSeconds: expiresAtMs
            ? Math.max(0, Math.floor((expiresAtMs - auth.clock.now()) / 1000))
            : undefined
        });
      }
    );
  }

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
        'Searches Photos Drive by album (optionally recursive), date range, and/or GPS location radius. For natural-language visual descriptions (e.g. "ramen" or "beach sunset"), use search_photos_by_text instead.',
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
          .describe('Pagination token from a previous search_photos call.')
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

      return withAuth(extra, async (token) => {
        const res = await apiClient.searchMediaItems(token, args);
        return jsonResult(res);
      });
    }
  );

  server.registerTool(
    'search_photos_by_text',
    {
      title: 'Search photos by natural-language description',
      description:
        'Semantically searches Photos Drive using a local CLIP text encoder and vector search. Great for visual descriptions like "sunset over mountains", "sushi dinner", or "golden retriever".',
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
          .describe('Maximum number of matching photos to return (1-50).')
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true
      }
    },
    async (
      { query, earliestDateTaken, latestDateTaken, withinMediaItemIds, topK },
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
        return jsonResult({
          query,
          count: res.mediaItems.length,
          mediaItems: res.mediaItems
        });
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
        'Downloads a resized copy of a photo so you can inspect it visually. Keep width/height modest (default 800x800) to avoid oversized payloads.',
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

function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

function jsonResult(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}
