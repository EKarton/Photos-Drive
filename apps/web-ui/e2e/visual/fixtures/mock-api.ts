import { Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const WEB_API_ORIGIN = 'http://localhost:3000';
const MOCK_PHOTOS_ORIGIN = 'http://127.0.0.1:4200/mock-photos';
const FIXTURE_IMAGES_DIR = path.join(__dirname, 'images');

interface MockAlbum {
  id: string;
  albumName: string;
  parentAlbumId?: string;
  numMediaItems: number;
  numChildAlbums: number;
}

interface MockMediaItem {
  id: string;
  fileName: string;
  hashCode: string;
  gPhotosMediaItemId: string;
  width: number;
  height: number;
  dateTaken: string;
  mimeType: string;
  location?: {
    latitude: number;
    longitude: number;
  };
}

export const MOCK_ALBUMS: Record<string, MockAlbum> = {
  root: {
    id: 'root',
    albumName: '',
    numMediaItems: 6,
    numChildAlbums: 3,
  },
  'album-japan': {
    id: 'album-japan',
    albumName: 'Japan 2025',
    parentAlbumId: 'root',
    numMediaItems: 4,
    numChildAlbums: 1,
  },
  'album-roadtrip': {
    id: 'album-roadtrip',
    albumName: 'Summer Road Trip',
    parentAlbumId: 'root',
    numMediaItems: 2,
    numChildAlbums: 0,
  },
  'album-architecture': {
    id: 'album-architecture',
    albumName: 'Architecture',
    parentAlbumId: 'root',
    numMediaItems: 3,
    numChildAlbums: 0,
  },
  'empty-album': {
    id: 'empty-album',
    albumName: 'Empty Album',
    parentAlbumId: 'root',
    numMediaItems: 0,
    numChildAlbums: 0,
  },
};

export const MOCK_MEDIA_ITEMS: MockMediaItem[] = [
  {
    id: 'media-1',
    fileName: 'IMG_20250714_kyoto_sunrise.jpg',
    hashCode: 'hash-1',
    gPhotosMediaItemId: 'gp-1',
    width: 800,
    height: 600,
    dateTaken: '2025-07-14T18:30:00.000Z',
    mimeType: 'image/jpeg',
    location: { latitude: 35.0116, longitude: 135.7681 },
  },
  {
    id: 'media-2',
    fileName: 'IMG_20250716_pacific_coast.jpg',
    hashCode: 'hash-2',
    gPhotosMediaItemId: 'gp-2',
    width: 600,
    height: 800,
    dateTaken: '2025-07-16T21:15:00.000Z',
    mimeType: 'image/jpeg',
    location: { latitude: 37.7749, longitude: -122.4194 },
  },
  {
    id: 'media-3',
    fileName: 'IMG_20250720_alpine_ridge.jpg',
    hashCode: 'hash-3',
    gPhotosMediaItemId: 'gp-3',
    width: 900,
    height: 600,
    dateTaken: '2025-07-20T14:05:00.000Z',
    mimeType: 'image/jpeg',
    location: { latitude: 46.8182, longitude: 8.2275 },
  },
  {
    id: 'media-4',
    fileName: 'IMG_20250802_desert_dunes.jpg',
    hashCode: 'hash-4',
    gPhotosMediaItemId: 'gp-4',
    width: 750,
    height: 950,
    dateTaken: '2025-08-02T16:45:00.000Z',
    mimeType: 'image/jpeg',
    location: { latitude: 36.1699, longitude: -115.1398 },
  },
  {
    id: 'media-5',
    fileName: 'IMG_20250810_emerald_valley.jpg',
    hashCode: 'hash-5',
    gPhotosMediaItemId: 'gp-5',
    width: 800,
    height: 550,
    dateTaken: '2025-08-10T09:20:00.000Z',
    mimeType: 'image/jpeg',
    location: { latitude: 48.8566, longitude: 2.3522 },
  },
  {
    id: 'media-6',
    fileName: 'IMG_20250819_harbor_lights.jpg',
    hashCode: 'hash-6',
    gPhotosMediaItemId: 'gp-6',
    width: 700,
    height: 700,
    dateTaken: '2025-08-19T23:00:00.000Z',
    mimeType: 'image/jpeg',
    location: { latitude: -33.8688, longitude: 151.2093 },
  },
];

const SIMPLIFIED_WORLD_GEOJSON = {
  type: 'FeatureCollection',
  features: [
    // North America (stylized)
    {
      type: 'Feature',
      properties: { name: 'NA' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-140, 62],
            [-125, 49],
            [-122, 32],
            [-105, 20],
            [-82, 24],
            [-70, 44],
            [-58, 52],
            [-95, 68],
            [-140, 62],
          ],
        ],
      },
    },
    // South America (stylized)
    {
      type: 'Feature',
      properties: { name: 'SA' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-80, 10],
            [-60, 5],
            [-35, -8],
            [-52, -34],
            [-68, -54],
            [-74, -20],
            [-80, 10],
          ],
        ],
      },
    },
    // Europe & Asia (stylized)
    {
      type: 'Feature',
      properties: { name: 'EUASIA' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-10, 36],
            [2, 51],
            [28, 68],
            [110, 70],
            [145, 52],
            [138, 34],
            [108, 18],
            [72, 22],
            [40, 32],
            [12, 42],
            [-10, 36],
          ],
        ],
      },
    },
    // Africa (stylized)
    {
      type: 'Feature',
      properties: { name: 'AF' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-16, 16],
            [10, 34],
            [35, 30],
            [50, 10],
            [34, -34],
            [16, -34],
            [8, 4],
            [-16, 16],
          ],
        ],
      },
    },
    // Australia (stylized)
    {
      type: 'Feature',
      properties: { name: 'AU' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [114, -22],
            [136, -12],
            [153, -28],
            [146, -38],
            [116, -34],
            [114, -22],
          ],
        ],
      },
    },
  ],
};

function buildOfflineMapboxStyle(isDark: boolean) {
  return {
    version: 8,
    name: isDark ? 'offline-dark' : 'offline-light',
    transition: { duration: 0, delay: 0 },
    sources: {
      land: {
        type: 'geojson',
        data: SIMPLIFIED_WORLD_GEOJSON,
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': isDark ? '#0f172a' : '#dbeafe',
        },
      },
      {
        id: 'land-fill',
        type: 'fill',
        source: 'land',
        paint: {
          'fill-color': isDark ? '#1e293b' : '#f8fafc',
          'fill-outline-color': isDark ? '#475569' : '#94a3b8',
        },
      },
    ],
  };
}

function resolveFixtureImagePath(cleanFileName: string): string {
  const safeName = path.basename(cleanFileName);
  const candidate = path.join(FIXTURE_IMAGES_DIR, safeName);
  if (fs.existsSync(candidate)) {
    return candidate;
  }
  return path.join(FIXTURE_IMAGES_DIR, 'media-1.svg');
}

/**
 * Installs deterministic network mocks for the Photos Drive Web API, Google Photos
 * images, Mapbox styles/telemetry, and Gemini API responses.
 */
export async function installAppMocks(page: Page): Promise<void> {
  // 1. Mock unified OAuth 2.1 token exchange and /api/v1/auth/me
  await page.route(`${WEB_API_ORIGIN}/auth/v1/oauth/token`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access_token: 'mock-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    }),
  );
  await page.route(`${WEB_API_ORIGIN}/api/v1/auth/me`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        userId: 'mock-user',
        userProfileUrl: `${MOCK_PHOTOS_ORIGIN}/avatar.svg`,
        mapboxApiToken: 'pk.eyJ1IjoibW9jayIsImEiOiJtb2NrIn0.mock',
      }),
    }),
  );

  // 2. Mock albums list & album details
  await page.route(`${WEB_API_ORIGIN}/api/v1/albums**`, (route) => {
    const url = new URL(route.request().url());
    const match = url.pathname.match(/^\/api\/v1\/albums\/([^/]+)$/);

    if (match) {
      const albumId = decodeURIComponent(match[1]);
      const album = MOCK_ALBUMS[albumId] ?? MOCK_ALBUMS['root'];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(album),
      });
    }

    const parentAlbumId = url.searchParams.get('parentAlbumId') ?? 'root';
    const childAlbums = Object.values(MOCK_ALBUMS).filter(
      (a) => a.parentAlbumId === parentAlbumId && a.id !== 'empty-album',
    );

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        albums: childAlbums,
      }),
    });
  });

  // 3. Mock media items search, sample, bulk-get, vector-search, and details
  await page.route(`${WEB_API_ORIGIN}/api/v1/media-items/**`, async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;

    if (
      pathname === '/api/v1/media-items/search' ||
      pathname === '/api/v1/media-items/sample'
    ) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mediaItems: MOCK_MEDIA_ITEMS,
        }),
      });
    }

    if (pathname === '/api/v1/media-items/bulk-get') {
      const body = route.request().postDataJSON() as {
        mediaItemIds?: string[];
      };
      const requestedIds = new Set(body?.mediaItemIds ?? []);
      const matched = MOCK_MEDIA_ITEMS.filter((m) => requestedIds.has(m.id));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mediaItems: matched,
        }),
      });
    }

    if (pathname === '/api/v1/media-items/vector-search') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mediaItems: MOCK_MEDIA_ITEMS.slice(0, 3),
        }),
      });
    }

    const detailMatch = pathname.match(/^\/api\/v1\/media-items\/([^/]+)$/);
    if (detailMatch) {
      const mediaItemId = decodeURIComponent(detailMatch[1]);
      const item =
        MOCK_MEDIA_ITEMS.find((m) => m.id === mediaItemId) ??
        MOCK_MEDIA_ITEMS[0];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(item),
      });
    }

    return route.fulfill({ status: 404, body: 'Not found' });
  });

  // 4. Mock storage item details (provider-agnostic + legacy Google Photos route)
  await page.route(
    `${WEB_API_ORIGIN}/api/v1/storage/media-items/**`,
    (route) => {
      const url = new URL(route.request().url());
      const storageId = decodeURIComponent(
        url.pathname.split('/').pop() ?? 'gp-1',
      );
      const item =
        MOCK_MEDIA_ITEMS.find((m) => m.gPhotosMediaItemId === storageId) ??
        MOCK_MEDIA_ITEMS[0];
      const baseUrl = `${MOCK_PHOTOS_ORIGIN}/${item.id}.svg`;

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          thumbnailUrl: baseUrl,
          fullUrl: `${baseUrl}=w${item.width}-h${item.height}`,
          downloadUrl: `${baseUrl}=d`,
          mimeType: item.mimeType,
          width: item.width,
          height: item.height,
        }),
      });
    },
  );

  await page.route(
    `${WEB_API_ORIGIN}/api/v1/storage/gphotos/media-items/**`,
    (route) => {
      const url = new URL(route.request().url());
      const gpId = decodeURIComponent(url.pathname.split('/').pop() ?? 'gp-1');
      const item =
        MOCK_MEDIA_ITEMS.find((m) => m.gPhotosMediaItemId === gpId) ??
        MOCK_MEDIA_ITEMS[0];

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          baseUrl: `${MOCK_PHOTOS_ORIGIN}/${item.id}.svg`,
          mimeType: item.mimeType,
          mediaMetadata: {
            creationTime: item.dateTaken,
            width: String(item.width),
            height: String(item.height),
          },
        }),
      });
    },
  );

  // 5. Serve deterministic SVG fixture photos & avatar from disk (handles Google Photos =w..-h.. / =d suffixes)
  await page.route(`${MOCK_PHOTOS_ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const rawFile = url.pathname.split('/').pop() ?? '';
    const cleanFile = rawFile.split('=')[0];

    return route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      path: resolveFixtureImagePath(cleanFile),
    });
  });

  // 6. Mock heatmap tiles API
  await page.route(`${WEB_API_ORIGIN}/api/v1/maps/heatmap**`, (route) => {
    const points = MOCK_MEDIA_ITEMS.filter((item) => !!item.location).map(
      (item, idx) => ({
        count: idx % 2 === 0 ? 4 : 1,
        latitude: item.location!.latitude,
        longitude: item.location!.longitude,
        sampledMediaItemId: item.id,
      }),
    );

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ points }),
    });
  });

  // 7. Mock Mapbox GL styles, session auth, and telemetry
  await page.route('https://api.mapbox.com/map-sessions/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{}',
    }),
  );

  await page.route('https://api.mapbox.com/styles/v1/mapbox/**', (route) => {
    const isDark = route.request().url().includes('dark-v11');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(buildOfflineMapboxStyle(isDark)),
    });
  });

  await page.route('https://events.mapbox.com/**', (route) =>
    route.fulfill({ status: 204, body: '' }),
  );

  // 8. Mock Gemini API responses for ChatDialogComponent
  await page.route('https://generativelanguage.googleapis.com/**', (route) => {
    const structuredAnswer = JSON.stringify({
      output:
        'I found **3 scenic photos** from your 2025 travels, including Kyoto Sunrise, Pacific Coast, and Alpine Ridge.',
      mediaItemIds: ['media-1', 'media-2', 'media-3'],
    });

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text: `\`\`\`json\n${structuredAnswer}\n\`\`\`` }],
            },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        usageMetadata: {
          promptTokenCount: 24,
          candidatesTokenCount: 36,
          totalTokenCount: 60,
        },
      }),
    });
  });
}

/**
 * Signs into the Angular app using the real OAuth callback route backed by mocked APIs,
 * populating NgRx AuthState and landing on `redirectPath`.
 */
export async function signInAndNavigate(
  page: Page,
  redirectPath: string,
): Promise<void> {
  await installAppMocks(page);

  await page.addInitScript((targetPath) => {
    localStorage.setItem('auth_redirect_path', targetPath);
    sessionStorage.setItem('oauth_state', 'mock-e2e-state');
    sessionStorage.setItem(
      'oauth_code_verifier',
      'mock-e2e-code-verifier-at-least-43-characters-long',
    );
  }, redirectPath);

  await page.goto(
    '/auth/v1/oauth/callback?code=mock-e2e-code&state=mock-e2e-state',
  );
  await page.waitForURL(`**${redirectPath}`);
}
