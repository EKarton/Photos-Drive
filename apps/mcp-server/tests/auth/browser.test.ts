import type { ChildProcess, execFile } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { SystemBrowserOpener } from '../../src/auth/browser.js';

describe('SystemBrowserOpener', () => {
  const createMockExecFile = () => {
    const unref = vi.fn();
    const mock = vi.fn(
      (_cmd, _args, _cb) => ({ unref }) as unknown as ChildProcess
    );
    return {
      execFileFn: mock as unknown as typeof execFile,
      mock,
      unref
    };
  };

  it('opens HTTPS URLs on macOS using open without a shell', () => {
    const { execFileFn, mock, unref } = createMockExecFile();
    const opener = new SystemBrowserOpener('darwin', execFileFn);

    const opened = opener.open(
      'https://api.example.com/auth/v1/cli/authorize?state=abc'
    );

    expect(opened).toBe(true);
    expect(mock).toHaveBeenCalledWith(
      'open',
      ['https://api.example.com/auth/v1/cli/authorize?state=abc'],
      expect.any(Function)
    );
    expect(unref).toHaveBeenCalledTimes(1);
  });

  it('opens loopback HTTP URLs on Linux and Windows', () => {
    const linux = createMockExecFile();
    const linuxOpener = new SystemBrowserOpener('linux', linux.execFileFn);
    expect(linuxOpener.open('http://127.0.0.1:3000/auth')).toBe(true);
    expect(linux.mock).toHaveBeenCalledWith(
      'xdg-open',
      ['http://127.0.0.1:3000/auth'],
      expect.any(Function)
    );

    const win = createMockExecFile();
    const winOpener = new SystemBrowserOpener('win32', win.execFileFn);
    expect(winOpener.open('http://localhost:3000/auth')).toBe(true);
    expect(win.mock).toHaveBeenCalledWith(
      'rundll32',
      ['url.dll,FileProtocolHandler', 'http://localhost:3000/auth'],
      expect.any(Function)
    );
  });

  it.each([
    'not-a-url',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'http://evil.com/phish'
  ])('refuses unsafe URL %s', (badUrl) => {
    const { execFileFn, mock } = createMockExecFile();
    const opener = new SystemBrowserOpener('darwin', execFileFn);

    expect(opener.open(badUrl)).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  });

  it('returns false when execFile throws synchronously', () => {
    const throwingExecFile = vi.fn(() => {
      throw new Error('ENOENT');
    }) as unknown as typeof execFile;
    const opener = new SystemBrowserOpener('darwin', throwingExecFile);

    expect(opener.open('https://api.example.com/login')).toBe(false);
  });

  it('logs to stderr when execFile callback receives an error', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mockExecFile = vi.fn((_cmd, _args, cb) => {
      cb(new Error('spawn failed'));
      return { unref: vi.fn() } as unknown as ChildProcess;
    }) as unknown as typeof execFile;
    const opener = new SystemBrowserOpener('linux', mockExecFile);

    expect(opener.open('https://api.example.com/login')).toBe(true);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('spawn failed')
    );
  });
});
