import {
  expect,
  expectFullPageScreenshot,
  test,
} from './fixtures/test-fixtures';

test.describe('Public Pages Visual Regression', () => {
  test('home page matches prefers-color-scheme and renders correctly', async ({
    page,
    colorScheme,
  }) => {
    const expectedTheme = colorScheme === 'dark' ? 'dark' : 'light';

    await page.goto('/');

    await expect(
      page.getByRole('heading', { name: 'Photos Drive' }),
    ).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      expectedTheme,
    );
    await expect(page.locator('html')).toHaveClass(expectedTheme);

    await expectFullPageScreenshot(page, 'home-page.png');
  });

  test('home page honors user saved theme over prefers-color-scheme', async ({
    page,
    colorScheme,
  }) => {
    const initialTheme = colorScheme === 'dark' ? 'dark' : 'light';
    const toggledTheme = initialTheme === 'dark' ? 'light' : 'dark';

    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      initialTheme,
    );

    await page.locator('app-theme-toggle-button button').click();
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      toggledTheme,
    );

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      toggledTheme,
    );
  });

  test('404 not found page renders correctly', async ({
    page,
    colorScheme,
  }) => {
    const expectedTheme = colorScheme === 'dark' ? 'dark' : 'light';

    await page.goto('/404');

    await expect(
      page.getByRole('heading', { name: 'Page not found' }),
    ).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      expectedTheme,
    );
    await expect(page.locator('html')).toHaveClass(expectedTheme);
    await expectFullPageScreenshot(page, 'not-found-page.png');
  });
});
