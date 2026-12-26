import { generateKeyPairSync } from 'node:crypto';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Request, Response } from 'express';
import { importPKCS8, SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import {
  HostedOAuthProvider,
  InMemoryOAuthClientsStore,
  isAllowedClientRedirectUri
} from '../../src/auth/hostedOAuthProvider.js';
import {
  computeCodeChallenge,
  generateCodeVerifier
} from '../../src/auth/pkce.js';

function createEd25519KeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString()
  };
}

async function signJwt(
  privateKeyPem: string,
  options: {
    sub?: string;
    aud?: string;
    iss?: string;
    expSecondsFromNow?: number;
    nowMs?: number;
  } = {}
): Promise<string> {
  const key = await importPKCS8(privateKeyPem, 'EdDSA');
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const jwt = new SignJWT()
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt(nowSec)
    .setIssuer(options.iss ?? 'Photos-Drive')
    .setAudience(options.aud ?? 'Photos-Drive-Mcp')
    .setExpirationTime(nowSec + (options.expSecondsFromNow ?? 3600));
  if (options.sub !== undefined) {
    jwt.setSubject(options.sub);
  }
  return await jwt.sign(key);
}

function createMockResponse() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let redirectLocation: string | undefined;
  let body: string | undefined;

  const res = {
    setHeader: vi.fn((k: string, v: string) => {
      headers[k.toLowerCase()] = v;
      return res;
    }),
    status: vi.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    type: vi.fn(() => res),
    send: vi.fn((text: string) => {
      body = text;
      return res;
    }),
    redirect: vi.fn((url: string) => {
      statusCode = 302;
      redirectLocation = url;
      return res;
    })
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getRedirect: () => redirectLocation,
    getBody: () => body,
    getHeaders: () => headers
  };
}

describe('isAllowedClientRedirectUri', () => {
  it('allows loopback HTTP and HTTPS URIs by default', () => {
    expect(isAllowedClientRedirectUri('http://127.0.0.1:4567/callback')).toBe(
      true
    );
    expect(isAllowedClientRedirectUri('http://localhost:8080/cb')).toBe(true);
    expect(
      isAllowedClientRedirectUri('https://claude.ai/api/mcp/auth_callback')
    ).toBe(true);
  });

  it('enforces allowedRedirectOrigins for non-loopback HTTPS when configured', () => {
    const allowed = ['https://claude.ai'];
    expect(
      isAllowedClientRedirectUri(
        'https://claude.ai/api/mcp/auth_callback',
        allowed
      )
    ).toBe(true);
    expect(
      isAllowedClientRedirectUri('http://127.0.0.1:9999/cb', allowed)
    ).toBe(true);
    expect(
      isAllowedClientRedirectUri('https://evil.example.com/cb', allowed)
    ).toBe(false);
  });

  it.each([
    'not-a-url',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'http://evil.example.com/cb',
    'https://claude.ai/cb#fragment'
  ])('rejects unsafe redirect URI %s', (uri) => {
    expect(isAllowedClientRedirectUri(uri)).toBe(false);
  });
});

describe('InMemoryOAuthClientsStore', () => {
  it('registers, expires, and caps clients', async () => {
    let nowMs = 1_700_000_000_000;
    const store = new InMemoryOAuthClientsStore({
      clock: { now: () => nowMs },
      maxClients: 2
    });

    const clientA: OAuthClientInformationFull = {
      client_id: 'client-a',
      redirect_uris: ['http://127.0.0.1:4000/cb'],
      client_secret_expires_at: Math.floor(nowMs / 1000) + 60
    };
    const clientB: OAuthClientInformationFull = {
      client_id: 'client-b',
      redirect_uris: ['https://claude.ai/cb']
    };
    const clientC: OAuthClientInformationFull = {
      client_id: 'client-c',
      redirect_uris: ['http://localhost:5000/cb']
    };

    await store.registerClient(clientA);
    expect(await store.getClient('client-a')).toEqual(clientA);
    expect(await store.getClient('missing')).toBeUndefined();

    // Evicts oldest when exceeding maxClients.
    await store.registerClient(clientB);
    await store.registerClient(clientC);
    expect(await store.getClient('client-a')).toBeUndefined();
    expect(await store.getClient('client-b')).toEqual(clientB);
    expect(await store.getClient('client-c')).toEqual(clientC);

    // Expires client after TTL.
    nowMs += 31 * 24 * 60 * 60 * 1000;
    expect(await store.getClient('client-b')).toBeUndefined();
  });

  it('rejects clients with missing or disallowed redirect_uris', async () => {
    const store = new InMemoryOAuthClientsStore({
      clock: { now: () => 1_700_000_000_000 }
    });

    await expect(
      store.registerClient({
        client_id: 'no-redirects',
        redirect_uris: []
      })
    ).rejects.toThrow(/redirect_uri/);

    await expect(
      store.registerClient({
        client_id: 'bad-redirect',
        redirect_uris: ['http://evil.example.com/cb']
      })
    ).rejects.toThrow(/Disallowed redirect_uri/);
  });
});

describe('HostedOAuthProvider', () => {
  const keys = createEd25519KeyPair();
  const client: OAuthClientInformationFull = {
    client_id: 'mcp-client-1',
    redirect_uris: ['http://127.0.0.1:43210/callback']
  };

  it('bridges authorize, upstream callback, PKCE challenge, and single-use code exchange', async () => {
    const nowMs = 1_700_000_000_000;
    const validJwt = await signJwt(keys.privateKeyPem, {
      sub: 'google-user-123',
      nowMs
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: validJwt,
          token_type: 'Bearer',
          expires_in: 3600
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const provider = new HostedOAuthProvider({
      apiUrl: 'https://api.example.com',
      publicUrl: 'https://mcp.example.com',
      jwtPublicKey: keys.publicKeyPem,
      clock: { now: () => nowMs },
      fetchFn: fetchMock
    });

    const clientVerifier = generateCodeVerifier();
    const clientChallenge = computeCodeChallenge(clientVerifier);

    // 1. authorize redirects to Photos Drive Web API /auth/v1/cli/authorize
    const authRes = createMockResponse();
    await provider.authorize(
      client,
      {
        redirectUri: 'http://127.0.0.1:43210/callback',
        state: 'client-state-xyz',
        codeChallenge: clientChallenge
      },
      authRes.res
    );

    expect(authRes.getStatus()).toBe(302);
    const upstreamUrl = new URL(authRes.getRedirect()!);
    expect(upstreamUrl.origin + upstreamUrl.pathname).toBe(
      'https://api.example.com/auth/v1/cli/authorize'
    );
    expect(upstreamUrl.searchParams.get('redirect_uri')).toBe(
      'https://mcp.example.com/oauth/callback'
    );
    const upstreamState = upstreamUrl.searchParams.get('state')!;
    const upstreamChallenge = upstreamUrl.searchParams.get('code_challenge')!;

    // 2. handleUpstreamCallback exchanges upstream code and redirects back to MCP client
    const cbRes = createMockResponse();
    await provider.handleUpstreamCallback(
      {
        query: { state: upstreamState, code: 'web-api-exchange-code' }
      } as unknown as Request,
      cbRes.res
    );

    expect(cbRes.getStatus()).toBe(302);
    const clientRedirect = new URL(cbRes.getRedirect()!);
    expect(clientRedirect.origin + clientRedirect.pathname).toBe(
      'http://127.0.0.1:43210/callback'
    );
    expect(clientRedirect.searchParams.get('state')).toBe('client-state-xyz');
    const mcpAuthCode = clientRedirect.searchParams.get('code')!;

    // Verify upstream token exchange payload
    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0]!;
    expect(tokenUrl).toBe('https://api.example.com/auth/v1/cli/token');
    const tokenBody = JSON.parse(tokenInit!.body as string);
    expect(tokenBody.code).toBe('web-api-exchange-code');
    expect(tokenBody.redirect_uri).toBe(
      'https://mcp.example.com/oauth/callback'
    );
    expect(computeCodeChallenge(tokenBody.code_verifier)).toBe(
      upstreamChallenge
    );

    // Replaying the same upstream state is rejected with 400
    const replayCb = createMockResponse();
    await provider.handleUpstreamCallback(
      {
        query: { state: upstreamState, code: 'web-api-exchange-code' }
      } as unknown as Request,
      replayCb.res
    );
    expect(replayCb.getStatus()).toBe(400);

    // 3. challengeForAuthorizationCode returns the client's PKCE challenge
    expect(
      await provider.challengeForAuthorizationCode(client, mcpAuthCode)
    ).toBe(clientChallenge);

    // 4. exchangeAuthorizationCode returns the short-lived Bearer JWT once
    const tokens = await provider.exchangeAuthorizationCode(
      client,
      mcpAuthCode,
      undefined,
      'http://127.0.0.1:43210/callback'
    );
    expect(tokens).toEqual({
      access_token: validJwt,
      token_type: 'Bearer',
      expires_in: 3600
    });

    // Replaying the auth code fails
    await expect(
      provider.exchangeAuthorizationCode(client, mcpAuthCode)
    ).rejects.toThrow(/Invalid or expired/);

    // 5. verifyAccessToken succeeds and returns subject & expiry
    const authInfo = await provider.verifyAccessToken(validJwt);
    expect(authInfo).toEqual({
      token: validJwt,
      clientId: 'photos-drive-mcp',
      scopes: [],
      expiresAt: Math.floor(nowMs / 1000) + 3600,
      extra: { subject: 'google-user-123' }
    });
  });

  it('handles upstream errors, bad queries, redirect mismatch, and rejects refresh tokens', async () => {
    const nowMs = 1_700_000_000_000;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('bad', { status: 400 }));

    const provider = new HostedOAuthProvider({
      apiUrl: 'https://api.example.com',
      publicUrl: 'https://mcp.example.com',
      jwtPublicKey: keys.publicKeyPem,
      clock: { now: () => nowMs },
      fetchFn: fetchMock
    });

    // Missing query state -> 400
    const badQuery = createMockResponse();
    await provider.handleUpstreamCallback(
      { query: {} } as unknown as Request,
      badQuery.res
    );
    expect(badQuery.getStatus()).toBe(400);

    // Upstream access_denied redirects error back to client
    const authRes1 = createMockResponse();
    await provider.authorize(
      client,
      {
        redirectUri: 'http://127.0.0.1:43210/callback',
        codeChallenge: 'challenge-1'
      },
      authRes1.res
    );
    const state1 = new URL(authRes1.getRedirect()!).searchParams.get('state')!;
    const cbDenied = createMockResponse();
    await provider.handleUpstreamCallback(
      {
        query: { state: state1, error: 'access_denied' }
      } as unknown as Request,
      cbDenied.res
    );
    expect(new URL(cbDenied.getRedirect()!).searchParams.get('error')).toBe(
      'access_denied'
    );

    // Upstream token HTTP 400 redirects server_error back to client
    const authRes2 = createMockResponse();
    await provider.authorize(
      client,
      {
        redirectUri: 'http://127.0.0.1:43210/callback',
        codeChallenge: 'challenge-2'
      },
      authRes2.res
    );
    const state2 = new URL(authRes2.getRedirect()!).searchParams.get('state')!;
    const cbFail = createMockResponse();
    await provider.handleUpstreamCallback(
      {
        query: { state: state2, code: 'upstream-code' }
      } as unknown as Request,
      cbFail.res
    );
    expect(new URL(cbFail.getRedirect()!).searchParams.get('error')).toBe(
      'server_error'
    );

    // Refresh tokens are rejected
    await expect(provider.exchangeRefreshToken()).rejects.toThrow(
      /Refresh tokens are not supported/
    );

    // Unknown auth code rejected in challengeForAuthorizationCode
    await expect(
      provider.challengeForAuthorizationCode(client, 'unknown-code')
    ).rejects.toThrow(/Invalid or expired/);
  });

  it('rejects invalid, wrong-audience, missing-sub, and expired JWTs', async () => {
    const nowMs = 1_700_000_000_000;
    const provider = new HostedOAuthProvider({
      apiUrl: 'https://api.example.com',
      publicUrl: 'https://mcp.example.com',
      jwtPublicKey: keys.publicKeyPem,
      clock: { now: () => nowMs }
    });

    await expect(provider.verifyAccessToken('not-a-jwt')).rejects.toThrow(
      /Invalid or expired/
    );

    const wrongAud = await signJwt(keys.privateKeyPem, {
      sub: 'user1',
      aud: 'Photos-Drive-WebUI',
      nowMs
    });
    await expect(provider.verifyAccessToken(wrongAud)).rejects.toThrow(
      /Invalid or expired/
    );

    const noSub = await signJwt(keys.privateKeyPem, { nowMs });
    await expect(provider.verifyAccessToken(noSub)).rejects.toThrow(
      /Invalid or expired/
    );

    const expired = await signJwt(keys.privateKeyPem, {
      sub: 'user1',
      expSecondsFromNow: -10,
      nowMs
    });
    await expect(provider.verifyAccessToken(expired)).rejects.toThrow(
      /Invalid or expired/
    );
  });

  it('rejects redirect_uri mismatch on exchangeAuthorizationCode', async () => {
    const nowMs = 1_700_000_000_000;
    const validJwt = await signJwt(keys.privateKeyPem, {
      sub: 'user1',
      nowMs
    });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: validJwt,
          token_type: 'Bearer',
          expires_in: 3600
        }),
        { status: 200 }
      )
    );

    const provider = new HostedOAuthProvider({
      apiUrl: 'https://api.example.com',
      publicUrl: 'https://mcp.example.com',
      jwtPublicKey: keys.publicKeyPem,
      clock: { now: () => nowMs },
      fetchFn: fetchMock
    });

    const authRes = createMockResponse();
    await provider.authorize(
      client,
      {
        redirectUri: 'http://127.0.0.1:43210/callback',
        codeChallenge: 'challenge'
      },
      authRes.res
    );
    const state = new URL(authRes.getRedirect()!).searchParams.get('state')!;
    const cbRes = createMockResponse();
    await provider.handleUpstreamCallback(
      { query: { state, code: 'upstream-code' } } as unknown as Request,
      cbRes.res
    );
    const code = new URL(cbRes.getRedirect()!).searchParams.get('code')!;

    await expect(
      provider.exchangeAuthorizationCode(
        client,
        code,
        undefined,
        'http://127.0.0.1:99999/other'
      )
    ).rejects.toThrow(/redirect_uri mismatch/);
  });
});
