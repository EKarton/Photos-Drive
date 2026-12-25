import { expect, Page, test as base } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const STABILIZE_CSS_PATH = path.join(__dirname, 'stabilize.css');
const STABILIZE_CSS = fs.readFileSync(STABILIZE_CSS_PATH, 'utf-8');
const FIXED_TIMESTAMP_ISO = '2026-01-15T12:00:00.000Z';

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.clock.setFixedTime(new Date(FIXED_TIMESTAMP_ISO));

    // Inject stabilization CSS as early as possible so transitions (e.g. ngx-masonry) never animate.
    await page.addInitScript((css) => {
      const inject = () => {
        if (document.getElementById('e2e-stabilize-css')) return;
        const style = document.createElement('style');
        style.id = 'e2e-stabilize-css';
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
      };
      if (document.documentElement) {
        inject();
      }
      document.addEventListener('DOMContentLoaded', inject, { once: true });
    }, STABILIZE_CSS);

    // Prevent OpenClipEmbedderService from downloading large HuggingFace models during UI tests.
    await page.route('**/*huggingface.co/**', (route) => route.abort());

    await use(page);
  },
});

export { expect };

/**
 * Waits for CSS stabilization, font loading, visible images decoding, and paint frames
 * so full-page screenshots are deterministic across runs.
 */
export async function waitForVisualStability(page: Page): Promise<void> {
  // Ensure Angular has bootstrapped and ThemeEffects has applied the active theme class.
  await page.waitForFunction(() => {
    const root = document.querySelector('app-root');
    const themeClass = document.documentElement.getAttribute('class');
    return (
      !!root &&
      root.childElementCount > 0 &&
      (themeClass === 'light' || themeClass === 'dark')
    );
  });

  await page.addStyleTag({ path: STABILIZE_CSS_PATH });

  await page.evaluate(async () => {
    await document.fonts.ready;

    const images = Array.from(document.querySelectorAll('img'));
    await Promise.all(
      images.map(async (img) => {
        if (img.loading === 'lazy') {
          img.loading = 'eager';
        }
        if (img.complete && img.naturalWidth > 0) {
          return;
        }
        await new Promise<void>((resolve) => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        });
      }),
    );

    // Wait for CSS background-image URLs (e.g., map cluster markers) to load and decode.
    const bgUrls = new Set<string>();
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const bg = getComputedStyle(el).backgroundImage;
      const match = bg && bg.match(/url\(["']?([^"')]+)["']?\)/);
      if (match?.[1] && !match[1].startsWith('data:')) {
        bgUrls.add(match[1]);
      }
    }
    await Promise.all(
      Array.from(bgUrls).map(
        (url) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = () =>
              img
                .decode()
                .catch(() => undefined)
                .finally(resolve);
            img.onerror = () => resolve();
            img.src = url;
          }),
      ),
    );

    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}

export async function expectFullPageScreenshot(
  page: Page,
  name: string,
  options?: Parameters<ReturnType<typeof expect<Page>>['toHaveScreenshot']>[1],
): Promise<void> {
  await waitForVisualStability(page);
  await expect(page).toHaveScreenshot(name, {
    fullPage: true,
    ...options,
  });
}
