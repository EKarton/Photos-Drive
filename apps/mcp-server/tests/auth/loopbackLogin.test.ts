import { describe, expect, it, vi } from 'vitest';
import {
  CLI_OAUTH_CLIENT_ID,
  startLoopbackLogin
} from '../../src/auth/loopbackLogin.js';
import { computeCodeChallenge } from '../../src/auth/pkce.js';

describe('startLoopbackLogin', () => {
  it('completes PKCE loopback flow and verifies state + code_verifier', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: 'jwt-token-123',
          token_type: 'Bearer',
          expires_in: 3600
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const pending = await startLoopbackLogin({
      apiUrl: 'https://api.example.com',
      fetchFn: fetchMock
    });

    const authUrl = new URL(pending.authorizeUrl);
    expect(authUrl.origin + authUrl.pathname).toBe(
      'https://api.example.com/auth/v1/oauth/authorize'
    );
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('client_id')).toBe(CLI_OAUTH_CLIENT_ID);
    const redirectUri = authUrl.searchParams.get('redirect_uri')!;
    const state = authUrl.searchParams.get('state')!;
    const codeChallenge = authUrl.searchParams.get('code_challenge')!;
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');

    // Non-callback paths return 404 without terminating login.
    const notFoundRes = await fetch(new URL('/other', redirectUri));
    expect(notFoundRes.status).toBe(404);

    // Wrong state returns 400 without terminating login.
    const wrongStateRes = await fetch(
      `${redirectUri}?code=evil&state=wrong-state`
    );
    expect(wrongStateRes.status).toBe(400);
    expect(wrongStateRes.headers.get('content-security-policy')).toContain(
      "default-src 'none'"
    );

    // Valid callback exchanges code + verifier for JWT.
    const callbackRes = await fetch(
      `${redirectUri}?code=exchange-jwt&state=${encodeURIComponent(state)}`
    );
    expect(callbackRes.status).toBe(200);
    expect(await callbackRes.text()).toContain('Signed in to Photos Drive');

    const tokens = await pending.completion;
    expect(tokens).toEqual({
      access_token: 'jwt-token-123',
      token_type: 'Bearer',
      expires_in: 3600
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [tokenUrl, init] = fetchMock.mock.calls[0]!;
    expect(tokenUrl).toBe('https://api.example.com/auth/v1/oauth/token');
    const body = JSON.parse(init!.body as string);
    expect(body.grant_type).toBe('authorization_code');
    expect(body.client_id).toBe(CLI_OAUTH_CLIENT_ID);
    expect(body.code).toBe('exchange-jwt');
    expect(body.redirect_uri).toBe(redirectUri);
    expect(computeCodeChallenge(body.code_verifier)).toBe(codeChallenge);
  });

  it('rejects when callback reports access_denied', async () => {
    const pending = await startLoopbackLogin({
      apiUrl: 'https://api.example.com'
    });

    const authUrl = new URL(pending.authorizeUrl);
    const redirectUri = authUrl.searchParams.get('redirect_uri')!;
    const state = authUrl.searchParams.get('state')!;

    const res = await fetch(
      `${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}`
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Access was denied');

    await expect(pending.completion).rejects.toThrow('Access was denied');
  });

  it('rejects when token exchange fails', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('{"error":"invalid_grant"}', { status: 400 })
      );

    const pending = await startLoopbackLogin({
      apiUrl: 'https://api.example.com',
      fetchFn: fetchMock
    });

    const authUrl = new URL(pending.authorizeUrl);
    const redirectUri = authUrl.searchParams.get('redirect_uri')!;
    const state = authUrl.searchParams.get('state')!;

    const res = await fetch(
      `${redirectUri}?code=bad&state=${encodeURIComponent(state)}`
    );
    expect(res.status).toBe(500);

    await expect(pending.completion).rejects.toThrow('HTTP 400');
  });

  it('cancels cleanly and rejects completion', async () => {
    const pending = await startLoopbackLogin({
      apiUrl: 'https://api.example.com'
    });

    pending.cancel();
    // Second cancel is a no-op.
    pending.cancel();

    await expect(pending.completion).rejects.toThrow('cancelled');
  });

  it('times out if the user never completes sign-in', async () => {
    const pending = await startLoopbackLogin({
      apiUrl: 'https://api.example.com',
      timeoutMs: 30
    });

    await expect(pending.completion).rejects.toThrow('Timed out');
  });
});
