import { describe, expect, it, vi } from 'vitest';
import type {
  CliTokenResponse,
  PendingLogin
} from '../../src/auth/loopbackLogin.js';
import { SessionManager } from '../../src/auth/sessionManager.js';

describe('SessionManager', () => {
  const createDeferredLogin = (
    url = 'https://api.example.com/auth/v1/cli/authorize?s=1'
  ) => {
    let resolve!: (tokens: CliTokenResponse) => void;
    let reject!: (error: Error) => void;
    const completion = new Promise<CliTokenResponse>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    completion.catch(() => {});
    const cancel = vi.fn(() => reject(new Error('cancelled')));
    const pending: PendingLogin = { authorizeUrl: url, completion, cancel };
    return { pending, resolve, reject, cancel };
  };

  it('starts non-blocking sign-in, reuses pending listener, and stores token in memory', async () => {
    let currentMs = 1_700_000_000_000;
    const deferred = createDeferredLogin();
    const startLoginFn = vi.fn().mockResolvedValue(deferred.pending);
    const open = vi.fn().mockResolvedValue(true);

    const manager = new SessionManager({
      apiUrl: 'https://api.example.com',
      openBrowser: true,
      startLoginFn,
      browserOpener: { open },
      clock: { now: () => currentMs }
    });

    expect(manager.getAccessToken()).toBeNull();
    expect(manager.getStatus()).toEqual({
      signedIn: false,
      apiUrl: 'https://api.example.com',
      pendingLoginUrl: undefined
    });

    // First beginSignIn starts loopback listener and opens browser.
    const first = await manager.beginSignIn();
    expect(first).toEqual({
      status: 'sign_in_required',
      authorizeUrl: deferred.pending.authorizeUrl,
      browserOpened: true,
      reusedPendingLogin: false
    });
    expect(open).toHaveBeenCalledWith(deferred.pending.authorizeUrl);

    // Second beginSignIn reuses the active listener without spawning a second one.
    const second = await manager.beginSignIn();
    expect(second).toEqual({
      status: 'sign_in_required',
      authorizeUrl: deferred.pending.authorizeUrl,
      browserOpened: false,
      reusedPendingLogin: true
    });
    expect(startLoginFn).toHaveBeenCalledTimes(1);

    // Simulate browser completing login.
    deferred.resolve({
      access_token: 'jwt-123',
      token_type: 'Bearer',
      expires_in: 3600
    });
    await Promise.resolve();

    expect(manager.getAccessToken()).toBe('jwt-123');
    expect(manager.getStatus()).toEqual({
      signedIn: true,
      apiUrl: 'https://api.example.com',
      expiresAt: new Date(currentMs + 3600 * 1000).toISOString(),
      remainingSeconds: 3600
    });

    const already = await manager.beginSignIn();
    expect(already.status).toBe('already_signed_in');

    // Automatically signs out once within expiry skew window.
    currentMs += 3571 * 1000;
    expect(manager.getAccessToken()).toBeNull();
    expect(manager.getStatus().signedIn).toBe(false);
  });

  it('records login errors and allows retrying', async () => {
    const deferred = createDeferredLogin();
    const manager = new SessionManager({
      apiUrl: 'https://api.example.com',
      openBrowser: false,
      startLoginFn: vi.fn().mockResolvedValue(deferred.pending),
      browserOpener: { open: vi.fn().mockResolvedValue(false) },
      clock: { now: () => 1_700_000_000_000 }
    });

    const result = await manager.beginSignIn();
    expect(result.status).toBe('sign_in_required');
    if (result.status === 'sign_in_required') {
      expect(result.browserOpened).toBe(false);
    }

    deferred.reject(new Error('Access denied'));
    await Promise.resolve();

    expect(manager.getLastLoginError()).toBe('Access denied');
    expect(manager.getStatus().pendingLoginUrl).toBeUndefined();
  });

  it('signOut cancels pending login and clears session', async () => {
    const deferred = createDeferredLogin();
    const manager = new SessionManager({
      apiUrl: 'https://api.example.com',
      openBrowser: false,
      startLoginFn: vi.fn().mockResolvedValue(deferred.pending),
      browserOpener: { open: vi.fn().mockResolvedValue(false) },
      clock: { now: () => 1_700_000_000_000 }
    });

    await manager.beginSignIn();
    manager.signOut();

    expect(deferred.cancel).toHaveBeenCalledTimes(1);
    expect(manager.getAccessToken()).toBeNull();
    expect(manager.getLastLoginError()).toBeNull();
  });
});
