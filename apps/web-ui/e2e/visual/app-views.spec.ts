import { Page } from '@playwright/test';

import { MOCK_MEDIA_ITEMS, signInAndNavigate } from './fixtures/mock-api';
import {
  expect,
  expectFullPageScreenshot,
  test,
} from './fixtures/test-fixtures';

async function waitForPhotosGridToLoad(page: Page): Promise<void> {
  await expect(page.locator('.masonry-item')).toHaveCount(
    MOCK_MEDIA_ITEMS.length,
  );

  // Scroll each masonry item into view so ng-in-viewport triggers lazy loading on tall mobile viewports.
  await expect
    .poll(
      async () => {
        const items = page.locator('.masonry-item');
        const count = await items.count();
        for (let i = 0; i < count; i++) {
          await items.nth(i).scrollIntoViewIfNeeded();
        }
        await page.evaluate(() => window.scrollTo(0, 0));

        const loaded = await page
          .locator('[data-testid="media-item-image"]')
          .count();
        const loading = await page
          .locator('[data-testid="image-loading"]')
          .count();
        return loaded === MOCK_MEDIA_ITEMS.length && loading === 0;
      },
      { timeout: 15_000 },
    )
    .toBe(true);

  // Wait for ResizeObserver + ngx-masonry to settle into final item positions.
  await expect
    .poll(
      async () => {
        const snapshot = () =>
          page.evaluate(() =>
            Array.from(document.querySelectorAll('.masonry-item')).map((el) => {
              const r = el.getBoundingClientRect();
              return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
            }),
          );
        const first = await snapshot();
        await page.waitForTimeout(150);
        const second = await snapshot();
        return (
          first.length === MOCK_MEDIA_ITEMS.length &&
          JSON.stringify(first) === JSON.stringify(second)
        );
      },
      { timeout: 10_000 },
    )
    .toBe(true);
}

test.describe('Authenticated App Views Visual Regression', () => {
  test('albums root view renders album cards and photos masonry grid', async ({
    page,
  }) => {
    await signInAndNavigate(page, '/albums/root');

    await expect(page.getByRole('heading', { name: 'Albums' })).toBeVisible();
    await expect(page.locator('[data-testid="album"]')).toHaveCount(3);
    await waitForPhotosGridToLoad(page);

    await expectFullPageScreenshot(page, 'albums-root.png');
  });

  test('empty album view renders empty state cleanly', async ({ page }) => {
    await signInAndNavigate(page, '/albums/empty-album');

    await expect(
      page.getByText('There are no albums and no photos in this album.'),
    ).toBeVisible();

    await expectFullPageScreenshot(page, 'albums-empty.png');
  });

  test('photos list view renders masonry grid and controls', async ({
    page,
  }) => {
    await signInAndNavigate(page, '/photos');

    await expect(page.getByRole('heading', { name: 'Photos' })).toBeVisible();
    await waitForPhotosGridToLoad(page);

    await expectFullPageScreenshot(page, 'photos-list.png');
  });

  test('media viewer modal renders photo, UTC date, and location', async ({
    page,
  }) => {
    await signInAndNavigate(page, '/photos');
    await waitForPhotosGridToLoad(page);

    await page.locator('[data-testid="media-item-image"]').first().click();

    await expect(
      page.locator('[data-testid="media-viewer-image"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="media-viewer-formatted-date-text"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="media-viewer-location-text"]'),
    ).toBeVisible();

    await expectFullPageScreenshot(page, 'media-viewer.png');
  });

  test('photos map view renders offline Mapbox style, heatmap, and photo markers', async ({
    page,
  }) => {
    await signInAndNavigate(page, '/photos');

    // ImagesMapViewerComponent loads its initial style and then re-applies via isDarkMode$.
    // Wait for the 2nd style fetch to finish so markers are not recreated mid-screenshot.
    let styleFetchCount = 0;
    const secondStyleLoaded = new Promise<void>((resolve) => {
      page.on('response', (res) => {
        if (res.url().includes('/styles/v1/mapbox/')) {
          styleFetchCount += 1;
          if (styleFetchCount >= 2) {
            resolve();
          }
        }
      });
    });

    const viewDropdown = page.locator(
      'app-content-images-view-dropdown [role="button"]',
    );
    await expect(viewDropdown).toBeVisible();
    await viewDropdown.click();
    await page
      .locator(
        'app-content-images-view-dropdown [data-testid="map-view-radio-button"]',
      )
      .click();
    // Dismiss the DaisyUI focus-based dropdown before capturing the map.
    await page.getByRole('heading', { name: 'Photos' }).click();

    await expect(page.locator('canvas.mapboxgl-canvas')).toBeVisible();
    await secondStyleLoaded;
    await expect(page.getByText(/Loading .* tiles/)).toHaveCount(0);

    // ImagesMapViewerComponent applies the initial style and then re-applies via isDarkMode$.
    // Poll until all cluster markers are rendered, loaded (zero spinners), and stable across ticks.
    await expect
      .poll(
        async () => {
          const check = async () => ({
            loaded: await page.locator('[data-testid="image-loaded"]').count(),
            loading: await page
              .locator('[data-testid="image-loading"]')
              .count(),
            tilesLoading: await page.getByText(/Loading .* tiles/).count(),
          });

          const first = await check();
          if (
            first.loaded === 0 ||
            first.loading > 0 ||
            first.tilesLoading > 0
          ) {
            return false;
          }
          await page.waitForTimeout(350);
          const second = await check();
          return (
            second.loaded === first.loaded &&
            second.loading === 0 &&
            second.tilesLoading === 0
          );
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // Reset scroll after ImagesViewComponent's scrollIntoView effect so fullPage capture
    // does not shift the map viewport mid-screenshot, then allow SwiftShader + heatmap worker to settle.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(800);

    await expectFullPageScreenshot(page, 'photos-map.png', {
      maxDiffPixelRatio: 0.005,
    });
  });

  test('AI chat dialog renders mocked Gemini response and photo gallery', async ({
    page,
  }) => {
    await signInAndNavigate(page, '/photos');
    await waitForPhotosGridToLoad(page);

    await page.locator('[data-testid="search-button"]').click();

    const searchInput = page.locator('dialog input[placeholder="Search"]');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('Show me my travel photos from 2025');
    await searchInput.press('Enter');

    await expect(page.getByText(/3 scenic photos/)).toBeVisible();
    await expect(
      page.locator(
        'app-chat-dialog-media-items-gallery [data-testid="media-item-image"]',
      ),
    ).toHaveCount(3);
    await expect(
      page.locator(
        'app-chat-dialog-media-items-gallery [data-testid="image-loading"]',
      ),
    ).toHaveCount(0);

    await expectFullPageScreenshot(page, 'chat-dialog.png');
  });
});
