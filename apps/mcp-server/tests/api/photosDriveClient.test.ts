import { describe, expect, it, vi } from 'vitest';
import {
  ForbiddenError,
  MAX_IMAGE_BYTES,
  PhotosDriveApiError,
  PhotosDriveClient,
  UnauthorizedError
} from '../../src/api/photosDriveClient.js';

const sampleAlbum = {
  id: 'c1:a1',
  albumName: 'Tokyo 2025',
  parentAlbumId: 'c1:root',
  numChildAlbums: 2,
  numMediaItems: 42
};

const sampleMediaItem = {
  id: 'c1:m1',
  fileName: 'IMG_0001.jpg',
  location: { latitude: 35.6762, longitude: 139.6503 },
  gPhotosMediaItemId: 'gp1:item1',
  albumId: 'c1:a1',
  width: 4032,
  height: 3024,
  dateTaken: '2025-05-10T12:00:00.000Z',
  mimeType: 'image/jpeg'
};

describe('PhotosDriveClient', () => {
  it('lists albums and gets album details with Bearer token', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ albums: [sampleAlbum], nextPageToken: 'tok1' }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sampleAlbum), { status: 200 })
      );

    const client = new PhotosDriveClient('https://api.example.com/', fetchMock);

    const listRes = await client.listAlbums('jwt-1', {
      parentAlbumId: 'root',
      pageSize: 10,
      pageToken: 'p0',
      sortBy: 'name',
      sortDir: 'asc'
    });
    expect(listRes).toEqual({ albums: [sampleAlbum], nextPageToken: 'tok1' });
    const [listUrl, listInit] = fetchMock.mock.calls[0]!;
    expect(listUrl).toBe(
      'https://api.example.com/api/v1/albums?parentAlbumId=root&pageSize=10&pageToken=p0&sortBy=name&sortDir=asc'
    );
    expect((listInit!.headers as Headers).get('authorization')).toBe(
      'Bearer jwt-1'
    );

    const detailsRes = await client.getAlbumDetails('jwt-1', 'c1:a1');
    expect(detailsRes).toEqual(sampleAlbum);
    expect(fetchMock.mock.calls[1]![0]).toBe(
      'https://api.example.com/api/v1/albums/c1%3Aa1'
    );
  });

  it('searches media items, runs vector search, and fetches item details', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ mediaItems: [sampleMediaItem] }), {
          status: 200
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ mediaItems: [sampleMediaItem] }), {
          status: 200
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sampleMediaItem), { status: 200 })
      );

    const client = new PhotosDriveClient('https://api.example.com', fetchMock);

    const searchRes = await client.searchMediaItems('jwt-1', {
      albumId: 'c1:a1',
      includeSubAlbums: true,
      earliest: '2025-05-01T00:00:00Z',
      latest: '2025-05-31T23:59:59Z',
      latitude: 35.6762,
      longitude: 139.6503,
      rangeMeters: 5000,
      sortBy: 'date-taken',
      sortDir: 'desc',
      pageSize: 20,
      pageToken: 'next1'
    });
    expect(searchRes.mediaItems).toEqual([sampleMediaItem]);
    expect(fetchMock.mock.calls[0]![0]).toContain('range=5000');
    expect(fetchMock.mock.calls[0]![0]).toContain('includeSubAlbums=true');

    const vectorRes = await client.vectorSearchMediaItems('jwt-1', {
      queryEmbedding: [0.1, 0.2, 0.3],
      topK: 5
    });
    expect(vectorRes.mediaItems).toEqual([sampleMediaItem]);
    expect(fetchMock.mock.calls[1]![1]!.method).toBe('POST');

    const detailRes = await client.getMediaItemDetails('jwt-1', 'c1:m1');
    expect(detailRes).toEqual(sampleMediaItem);
  });

  it('fetches media item image without leaking Bearer token across redirect', async () => {
    const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: {
            location: 'https://lh3.googleusercontent.com/photo=w800-h800'
          }
        })
      )
      .mockResolvedValueOnce(
        new Response(imageBytes, {
          status: 200,
          headers: {
            'content-type': 'image/jpeg; charset=binary',
            'content-length': String(imageBytes.byteLength)
          }
        })
      );

    const client = new PhotosDriveClient('https://api.example.com', fetchMock);

    const img = await client.getMediaItemImage('secret-jwt', 'c1:m1', {
      width: 800,
      height: 800
    });

    expect(img).toEqual({
      base64Data: imageBytes.toString('base64'),
      mimeType: 'image/jpeg'
    });

    // First call sends Authorization and does not auto-follow redirect.
    expect(fetchMock.mock.calls[0]![1]).toEqual({
      method: 'GET',
      headers: { Authorization: 'Bearer secret-jwt' },
      redirect: 'manual'
    });

    // Second call to Google Photos MUST NOT include Authorization.
    expect(fetchMock.mock.calls[1]![0]).toBe(
      'https://lh3.googleusercontent.com/photo=w800-h800'
    );
    expect(fetchMock.mock.calls[1]![1]).toEqual({
      method: 'GET',
      redirect: 'follow'
    });
  });

  it('rejects non-HTTPS image redirects, non-image MIME types, and oversized images', async () => {
    const insecureRedirectFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://evil.com/leak.jpg' }
      })
    );
    const client1 = new PhotosDriveClient(
      'https://api.example.com',
      insecureRedirectFetch
    );
    await expect(
      client1.getMediaItemImage('jwt', 'c1:m1', { width: 400, height: 400 })
    ).rejects.toThrow('non-HTTPS');

    const missingLocationFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302 }));
    const client2 = new PhotosDriveClient(
      'https://api.example.com',
      missingLocationFetch
    );
    await expect(
      client2.getMediaItemImage('jwt', 'c1:m1', { width: 400, height: 400 })
    ).rejects.toThrow('Location');

    const nonImageFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('<html>oops</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      })
    );
    const client3 = new PhotosDriveClient(
      'https://api.example.com',
      nonImageFetch
    );
    await expect(
      client3.getMediaItemImage('jwt', 'c1:m1', { width: 400, height: 400 })
    ).rejects.toThrow('Expected an image response');

    const hugeHeaderFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(new Uint8Array(10), {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'content-length': String(MAX_IMAGE_BYTES + 1)
        }
      })
    );
    const client4 = new PhotosDriveClient(
      'https://api.example.com',
      hugeHeaderFetch
    );
    await expect(
      client4.getMediaItemImage('jwt', 'c1:m1', { width: 400, height: 400 })
    ).rejects.toThrow('maximum allowed size');
  });

  it('maps 401, 403, and 500 responses to typed errors and validates entity IDs', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Invalid access token' }), {
          status: 401
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })
      )
      .mockResolvedValueOnce(new Response('Internal Error', { status: 500 }));

    const client = new PhotosDriveClient('https://api.example.com', fetchMock);

    await expect(client.listAlbums('jwt')).rejects.toBeInstanceOf(
      UnauthorizedError
    );
    await expect(client.listAlbums('jwt')).rejects.toBeInstanceOf(
      ForbiddenError
    );
    await expect(client.listAlbums('jwt')).rejects.toBeInstanceOf(
      PhotosDriveApiError
    );

    await expect(
      client.getMediaItemDetails('jwt', '../etc/passwd')
    ).rejects.toThrow('Invalid mediaItemId');
    await expect(client.getAlbumDetails('jwt', 'not-valid')).rejects.toThrow(
      'Invalid albumId'
    );
  });
});
