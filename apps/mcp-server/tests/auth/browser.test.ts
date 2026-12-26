import type { ChildProcess } from 'node:child_process';
import type open from 'open';
import { describe, expect, it, vi } from 'vitest';
import { SystemBrowserOpener } from '../../src/auth/browser.js';

describe('SystemBrowserOpener', () => {
  const createMockOpen = () => {
    const mock = vi.fn().mockResolvedValue({} as ChildProcess);
    return {
      openFn: mock as unknown as typeof open,
      mock
    };
  };

  it('opens HTTPS URLs using open', async () => {
    const { openFn, mock } = createMockOpen();
    const opener = new SystemBrowserOpener(openFn);

    const opened = await opener.open(
      'https://api.example.com/auth/v1/cli/authorize?state=abc'
    );

    expect(opened).toBe(true);
    expect(mock).toHaveBeenCalledWith(
      'https://api.example.com/auth/v1/cli/authorize?state=abc'
    );
  });

  it.each(['http://127.0.0.1:3000/auth', 'http://localhost:3000/auth'])(
    'opens loopback HTTP URL %s',
    async (loopbackUrl) => {
      const { openFn, mock } = createMockOpen();
      const opener = new SystemBrowserOpener(openFn);

      expect(await opener.open(loopbackUrl)).toBe(true);
      expect(mock).toHaveBeenCalledWith(loopbackUrl);
    }
  );

  it.each([
    'not-a-url',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'http://evil.com/phish'
  ])('refuses unsafe URL %s', async (badUrl) => {
    const { openFn, mock } = createMockOpen();
    const opener = new SystemBrowserOpener(openFn);

    expect(await opener.open(badUrl)).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  });

  it('logs to stderr and returns false when open rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingOpen = vi
      .fn()
      .mockRejectedValue(new Error('spawn failed')) as unknown as typeof open;
    const opener = new SystemBrowserOpener(failingOpen);

    expect(await opener.open('https://api.example.com/login')).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('spawn failed')
    );
  });
});
