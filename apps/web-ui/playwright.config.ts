import { defineConfig, devices } from '@playwright/test';

const CHROMIUM_LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--force-color-profile=srgb',
  '--font-render-hinting=none',
  '--disable-lcd-text',
  '--hide-scrollbars',
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
];

const DESKTOP_CHROME = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
};

const MOBILE_CHROME = {
  ...devices['Pixel 7'],
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
};

export default defineConfig({
  testDir: './e2e/visual',
  outputDir: './e2e/test-results',
  snapshotPathTemplate:
    '{testDir}/__screenshots__/{projectName}/{testFilePath}/{arg}{ext}',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  timeout: 60_000,
  workers: 2,
  reporter: [
    ['list'],
    ['html', { outputFolder: './e2e/playwright-report', open: 'never' }],
  ],

  expect: {
    timeout: 15_000,
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      maxDiffPixelRatio: 0.001,
    },
  },

  use: {
    baseURL: 'http://127.0.0.1:4200',
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    launchOptions: {
      args: CHROMIUM_LAUNCH_ARGS,
    },
  },

  webServer: {
    command:
      'npx serve -s dist/photos-drive-web-ui/browser -l tcp://127.0.0.1:4200 --no-clipboard',
    url: 'http://127.0.0.1:4200',
    reuseExistingServer: !process.env['CI'],
    timeout: 30_000,
  },

  projects: [
    {
      name: 'desktop-light',
      use: {
        ...DESKTOP_CHROME,
        colorScheme: 'light',
      },
    },
    {
      name: 'desktop-dark',
      use: {
        ...DESKTOP_CHROME,
        colorScheme: 'dark',
      },
    },
    {
      name: 'mobile-light',
      use: {
        ...MOBILE_CHROME,
        colorScheme: 'light',
      },
    },
    {
      name: 'mobile-dark',
      use: {
        ...MOBILE_CHROME,
        colorScheme: 'dark',
      },
    },
  ],
});
