import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ForbiddenError,
  PhotosDriveApiError,
  PhotosDriveClient,
  UnauthorizedError
} from '../src/api/photosDriveClient.js';
import { SystemClock } from '../src/auth/clock.js';
import type {
  CliTokenResponse,
  PendingLogin
} from '../src/auth/loopbackLogin.js';
import {
  HostedMcpAuthAdapter,
  LocalMcpAuthAdapter
} from '../src/auth/mcpAuthAdapter.js';
import { SessionManager } from '../src/auth/sessionManager.js';
import type { TextEmbedder } from '../src/embeddings/textEmbedder.js';
import { createPhotosDriveMcpServer } from '../src/server.js';

describe('Photos Drive MCP Server', () => {
  const setup = async (options?: { signedIn?: boolean }) => {
    let latestResolveLogin!: (tokens: CliTokenResponse) => void;
    let callCount = 0;

    const startLoginFn = vi.fn().mockImplementation(async () => {
      callCount += 1;
      const completion = new Promise<CliTokenResponse>((resolve) => {
        latestResolveLogin = resolve;
      });
      const pendingLogin: PendingLogin = {
        authorizeUrl: `https://api.example.com/auth/v1/cli/authorize?state=abc${callCount}`,
        completion,
        cancel: vi.fn()
      };
      return pendingLogin;
    });

    const sessionManager = new SessionManager({
      apiUrl: 'https://api.example.com',
      startLoginFn,
      clock: new SystemClock()
    });

    if (options?.signedIn) {
      await sessionManager.beginSignIn();
      latestResolveLogin({
        access_token: 'valid-jwt',
        token_type: 'Bearer',
        expires_in: 3600
      });
      await Promise.resolve();
    }

    const apiClient = {
      listAlbums: vi.fn(),
      getAlbumDetails: vi.fn(),
      searchMediaItems: vi.fn(),
      vectorSearchMediaItems: vi.fn(),
      getMediaItemDetails: vi.fn(),
      getMediaItemImage: vi.fn()
    } as unknown as PhotosDriveClient;

    const textEmbedder: TextEmbedder = {
      embedText: vi.fn().mockResolvedValue([0.5, 0.5, 0.5])
    };

    const server = createPhotosDriveMcpServer({
      authAdapter: new LocalMcpAuthAdapter(sessionManager),
      apiClient,
      textEmbedder
    });

    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport)
    ]);

    return {
      client,
      server,
      sessionManager,
      apiClient,
      textEmbedder,
      resolveLogin: (tokens: CliTokenResponse) => latestResolveLogin(tokens)
    };
  };

  it('registers all expected tools', async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();

    expect(tools.map((t) => t.name).sort()).toEqual([
      'auth_status',
      'get_album_details',
      'get_photo_details',
      'list_albums',
      'search_photos',
      'search_photos_by_text',
      'sign_in',
      'sign_out'
    ]);
  });

  it('prompts for non-blocking sign-in when unauthenticated, then succeeds after login', async () => {
    const { client, apiClient, textEmbedder, resolveLogin } = await setup({
      signedIn: false
    });

    const unauthRes = await client.callTool({
      name: 'search_photos_by_text',
      arguments: { query: 'ramen in Tokyo', topK: 5 }
    });
    expect(unauthRes.isError).toBeFalsy();
    const unauthText = (unauthRes.content as Array<{ text: string }>)[0]!.text;
    expect(unauthText).toContain(
      'https://api.example.com/auth/v1/cli/authorize?state=abc1'
    );
    expect(textEmbedder.embedText).not.toHaveBeenCalled();

    // User completes Google Sign-In in their browser.
    resolveLogin({
      access_token: 'fresh-jwt',
      token_type: 'Bearer',
      expires_in: 3600
    });
    await Promise.resolve();

    const statusRes = await client.callTool({
      name: 'auth_status',
      arguments: {}
    });
    const statusJson = JSON.parse(
      (statusRes.content as Array<{ text: string }>)[0]!.text
    );
    expect(statusJson.signedIn).toBe(true);

    vi.mocked(apiClient.vectorSearchMediaItems).mockResolvedValue({
      mediaItems: [
        {
          id: 'c1:m1',
          fileName: 'ramen.jpg',
          gPhotosMediaItemId: 'gp1:1',
          albumId: 'c1:a1',
          width: 1200,
          height: 900,
          dateTaken: '2025-05-10T12:00:00.000Z',
          mimeType: 'image/jpeg'
        },
        {
          id: 'c1:m2',
          fileName: 'broken.jpg',
          gPhotosMediaItemId: 'gp1:2',
          albumId: 'c1:a1',
          width: 800,
          height: 600,
          dateTaken: '2025-05-11T12:00:00.000Z',
          mimeType: 'image/jpeg'
        }
      ]
    });
    vi.mocked(apiClient.getMediaItemImage)
      .mockResolvedValueOnce({
        base64Data: 'UkFNRU4=',
        mimeType: 'image/jpeg'
      })
      .mockRejectedValueOnce(new Error('Image fetch failed'));

    const searchRes = await client.callTool({
      name: 'search_photos_by_text',
      arguments: { query: 'ramen in Tokyo', topK: 5 }
    });
    expect(textEmbedder.embedText).toHaveBeenCalledWith('ramen in Tokyo');
    expect(apiClient.vectorSearchMediaItems).toHaveBeenCalledWith('fresh-jwt', {
      queryEmbedding: [0.5, 0.5, 0.5],
      earliestDateTaken: undefined,
      latestDateTaken: undefined,
      withinMediaItemIds: undefined,
      topK: 5
    });
    const content = searchRes.content as Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mimeType: string }
    >;
    const payload = JSON.parse((content[0] as { text: string }).text);
    expect(payload.count).toBe(2);
    expect(payload.mediaItems[0].fileName).toBe('ramen.jpg');
    expect(payload.inlinedImages).toEqual([
      {
        index: 0,
        mediaItemId: 'c1:m1',
        fileName: 'ramen.jpg',
        dateTaken: '2025-05-10T12:00:00.000Z'
      }
    ]);
    expect(content).toHaveLength(2);
    expect(content[1]).toEqual({
      type: 'image',
      data: 'UkFNRU4=',
      mimeType: 'image/jpeg'
    });

    // Empty search returns no image blocks without calling getMediaItemImage.
    vi.mocked(apiClient.vectorSearchMediaItems).mockResolvedValueOnce({
      mediaItems: []
    });
    vi.mocked(apiClient.getMediaItemImage).mockClear();
    const emptyRes = await client.callTool({
      name: 'search_photos_by_text',
      arguments: { query: 'nothing matches', topK: 5 }
    });
    expect(apiClient.getMediaItemImage).not.toHaveBeenCalled();
    expect(emptyRes.content).toHaveLength(1);
  });

  it('supports sign_in, sign_out, albums, metadata search, and photo details with inline images', async () => {
    const { client, apiClient } = await setup({ signedIn: true });

    const signInAgain = await client.callTool({
      name: 'sign_in',
      arguments: {}
    });
    expect((signInAgain.content as Array<{ text: string }>)[0]!.text).toContain(
      'Already signed in'
    );

    vi.mocked(apiClient.listAlbums).mockResolvedValue({ albums: [] });
    await client.callTool({
      name: 'list_albums',
      arguments: { parentAlbumId: 'root' }
    });
    expect(apiClient.listAlbums).toHaveBeenCalledWith(
      'valid-jwt',
      expect.objectContaining({ parentAlbumId: 'root', pageSize: 25 })
    );

    vi.mocked(apiClient.getAlbumDetails).mockResolvedValue({
      id: 'c1:a1',
      albumName: 'Japan',
      parentAlbumId: null,
      numChildAlbums: 0,
      numMediaItems: 10
    });
    await client.callTool({
      name: 'get_album_details',
      arguments: { albumId: 'c1:a1' }
    });
    expect(apiClient.getAlbumDetails).toHaveBeenCalledWith(
      'valid-jwt',
      'c1:a1'
    );

    // Partial geo args rejected cleanly without calling API.
    const badGeo = await client.callTool({
      name: 'search_photos',
      arguments: { latitude: 35.6 }
    });
    expect(badGeo.isError).toBe(true);

    vi.mocked(apiClient.searchMediaItems).mockResolvedValue({
      mediaItems: [
        {
          id: 'c1:m9',
          fileName: 'tokyo.jpg',
          gPhotosMediaItemId: 'gp:9',
          albumId: 'c1:a1',
          width: 1000,
          height: 800,
          dateTaken: '2025-05-10T00:00:00.000Z',
          mimeType: 'image/jpeg'
        }
      ],
      nextPageToken: 'next-tok'
    });
    vi.mocked(apiClient.getMediaItemImage).mockResolvedValueOnce({
      base64Data: 'VE9LWU8=',
      mimeType: 'image/jpeg'
    });
    const metaSearchRes = await client.callTool({
      name: 'search_photos',
      arguments: {
        albumId: 'c1:a1',
        includeSubAlbums: true,
        latitude: 35.6,
        longitude: 139.6,
        rangeMeters: 1000
      }
    });
    expect(apiClient.searchMediaItems).toHaveBeenCalledTimes(1);
    expect(metaSearchRes.content).toHaveLength(2);
    const metaPayload = JSON.parse(
      (metaSearchRes.content as Array<{ text: string }>)[0]!.text
    );
    expect(metaPayload.inlinedImages).toEqual([
      {
        index: 0,
        mediaItemId: 'c1:m9',
        fileName: 'tokyo.jpg',
        dateTaken: '2025-05-10T00:00:00.000Z'
      }
    ]);

    vi.mocked(apiClient.getMediaItemDetails).mockResolvedValue({
      id: 'c1:m1',
      fileName: 'a.jpg',
      gPhotosMediaItemId: 'gp:1',
      albumId: 'c1:a1',
      width: 100,
      height: 100,
      dateTaken: '2025-05-10T00:00:00.000Z',
      mimeType: 'image/jpeg'
    });
    vi.mocked(apiClient.getMediaItemImage).mockResolvedValueOnce({
      base64Data: 'AQID',
      mimeType: 'image/jpeg'
    });
    const detailsRes = await client.callTool({
      name: 'get_photo_details',
      arguments: { mediaItemId: 'c1:m1' }
    });
    expect(apiClient.getMediaItemImage).toHaveBeenCalledWith(
      'valid-jwt',
      'c1:m1',
      { width: 800, height: 800 }
    );
    const detailsContent = detailsRes.content as Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mimeType: string }
    >;
    expect(detailsContent).toHaveLength(2);
    expect(detailsContent[1]).toEqual({
      type: 'image',
      data: 'AQID',
      mimeType: 'image/jpeg'
    });

    const signOutRes = await client.callTool({
      name: 'sign_out',
      arguments: {}
    });
    expect((signOutRes.content as Array<{ text: string }>)[0]!.text).toContain(
      'Signed out'
    );
  });

  it('handles 401 (auto sign-out + new link), 403 (forbidden), and 500 errors gracefully', async () => {
    const { client, apiClient, sessionManager } = await setup({
      signedIn: true
    });

    vi.mocked(apiClient.listAlbums).mockRejectedValueOnce(
      new UnauthorizedError()
    );
    const res401 = await client.callTool({
      name: 'list_albums',
      arguments: {}
    });
    expect(res401.isError).toBeFalsy();
    expect((res401.content as Array<{ text: string }>)[0]!.text).toContain(
      'session has expired'
    );
    expect(sessionManager.getAccessToken()).toBeNull();

    // Sign back in for 403 + 500 checks.
    const setup2 = await setup({ signedIn: true });
    vi.mocked(setup2.apiClient.listAlbums).mockRejectedValueOnce(
      new ForbiddenError()
    );
    const res403 = await setup2.client.callTool({
      name: 'list_albums',
      arguments: {}
    });
    expect(res403.isError).toBe(true);
    expect(setup2.sessionManager.getAccessToken()).toBeNull();

    const setup3 = await setup({ signedIn: true });
    vi.mocked(setup3.apiClient.listAlbums).mockRejectedValueOnce(
      new PhotosDriveApiError(500, 'DB down')
    );
    const res500 = await setup3.client.callTool({
      name: 'list_albums',
      arguments: {}
    });
    expect(res500.isError).toBe(true);
    expect((res500.content as Array<{ text: string }>)[0]!.text).toContain(
      'HTTP 500'
    );
  });

  it('returns auth error in hosted mode when authInfo is missing', async () => {
    const apiClient = {
      listAlbums: vi.fn(),
      getAlbumDetails: vi.fn(),
      searchMediaItems: vi.fn(),
      vectorSearchMediaItems: vi.fn(),
      getMediaItemDetails: vi.fn(),
      getMediaItemImage: vi.fn()
    } as unknown as PhotosDriveClient;

    const textEmbedder: TextEmbedder = {
      embedText: vi.fn().mockResolvedValue([0.5, 0.5, 0.5])
    };

    const authAdapter = new HostedMcpAuthAdapter(
      'https://api.example.com',
      new SystemClock()
    );
    const server = createPhotosDriveMcpServer({
      authAdapter,
      apiClient,
      textEmbedder
    });

    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport)
    ]);

    const statusRes = await client.callTool({
      name: 'auth_status',
      arguments: {}
    });
    expect(
      JSON.parse(
        (statusRes.content as Array<{ type: string; text: string }>)[0]!.text
      )
    ).toEqual({ signedIn: false, apiUrl: 'https://api.example.com' });

    const listRes = await client.callTool({
      name: 'list_albums',
      arguments: {}
    });
    expect(listRes.isError).toBe(true);
    expect(
      (listRes.content as Array<{ type: string; text: string }>)[0]!.text
    ).toContain('Authentication required');

    const unauthRes = await authAdapter.handleUnauthorized();
    expect(unauthRes.isError).toBe(true);
    expect(
      (unauthRes.content as Array<{ type: string; text: string }>)[0]!.text
    ).toContain('session has expired');

    const forbiddenRes = authAdapter.handleForbidden('Access denied');
    expect(forbiddenRes.isError).toBe(true);
    expect(
      (forbiddenRes.content as Array<{ type: string; text: string }>)[0]!.text
    ).toContain('Access denied');

    await client.close();
    await server.close();
  });
});
