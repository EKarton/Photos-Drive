import { generateKeyPairSync } from 'node:crypto';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Request, Response } from 'express';
import { importPKCS8, SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import {
  HostedOAuthProvider,
  isAllowedClientRedirectUri,
  StatelessOAuthClientsStore
} from '../../src/auth/hostedOAuthProvider.js';
import {
  computeCodeChallenge,
  generateCodeVerifier
} from '../../src/auth/pkce.js';

const OAUTH_SECRET = 'test-oauth-secret-at-least-32-chars-long-0123456789';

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

describe('StatelessOAuthClientsStore', () => {
  it('issues signed stateless client_id tokens readable by another replica and supports confidential secrets', async () => {
    let nowMs = 1_700_000_000_000;
    const replica1 = new StatelessOAuthClientsStore({
      oauthSecret: OAUTH_SECRET,
      clock: { now: () => nowMs }
    });
    const replica2 = new StatelessOAuthClientsStore({
      oauthSecret: OAUTH_SECRET,
      clock: { now: () => nowMs }
    });

    // Public client
    const registeredPublic = await replica1.registerClient({
      client_id: '',
      redirect_uris: ['http://127.0.0.1:4000/cb'],
      token_endpoint_auth_method: 'none'
    });
    const lookedUpPublic = await replica2.getClient(registeredPublic.client_id);
    expect(lookedUpPublic?.redirect_uris).toEqual(['http://127.0.0.1:4000/cb']);
    expect(lookedUpPublic?.client_secret).toBeUndefined();

    // Confidential client with deterministic HMAC-derived secret
    const registeredConf = await replica1.registerClient({
      client_id: '',
      redirect_uris: ['https://claude.ai/cb'],
      token_endpoint_auth_method: 'client_secret_post',
      client_secret_expires_at: Math.floor(nowMs / 1000) + 120
    });
    expect(registeredConf.client_secret).toBeTruthy();
    const lookedUpConf = await replica2.getClient(registeredConf.client_id);
    expect(lookedUpConf?.client_secret).toBe(registeredConf.client_secret);

    // Tightened allowedRedirectOrigins on replica invalidates previously issued client
    const restrictedReplica = new StatelessOAuthClientsStore({
      oauthSecret: OAUTH_SECRET,
      clock: { now: () => nowMs },
      allowedRedirectOrigins: ['https://other.example.com']
    });
    expect(
      await restrictedReplica.getClient(registeredConf.client_id)
    ).toBeUndefined();

    // Invalid/tampered client_id returns undefined
    expect(await replica2.getClient('not-a-jwt')).toBeUndefined();

    // Expired client returns undefined
    nowMs += 300 * 1000;
    expect(await replica2.getClient(registeredConf.client_id)).toBeUndefined();
  });

  it('rejects clients with missing or disallowed redirect_uris', async () => {
    const store = new StatelessOAuthClientsStore({
      oauthSecret: OAUTH_SECRET,
      clock: { now: () => 1_700_000_000_000 }
    });

    await expect(
      store.registerClient({
        client_id: '',
        redirect_uris: []
      })
    ).rejects.toThrow(/redirect_uri/);

    await expect(
      store.registerClient({
        client_id: '',
        redirect_uris: ['http://evil.example.com/cb']
      })
    ).rejects.toThrow(/Disallowed redirect_uri/);
  });
});

describe('HostedOAuthProvider (stateless across replicas)', () => {
  const keys = createEd25519KeyPair();

  it('completes register -> authorize -> callback -> token -> verify across completely separate replicas', async () => {
    let nowMs = 1_700_000_000_000;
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

    const makeReplica = () =>
      new HostedOAuthProvider({
        apiUrl: 'https://api.example.com',
        publicUrl: 'https://mcp.example.com',
        jwtPublicKey: keys.publicKeyPem,
        oauthSecret: OAUTH_SECRET,
        clock: { now: () => nowMs },
        fetchFn: fetchMock
      });

    const replica1 = makeReplica();
    const replica2 = makeReplica();
    const replica3 = makeReplica();
    const replica4 = makeReplica();

    // 1. Replica 1 registers client and starts /authorize
    const client = await replica1.clientsStore.registerClient({
      client_id: '',
      redirect_uris: ['http://127.0.0.1:43210/callback'],
      token_endpoint_auth_method: 'none'
    });

    const clientVerifier = generateCodeVerifier();
    const clientChallenge = computeCodeChallenge(clientVerifier);

    const authRes = createMockResponse();
    await replica1.authorize(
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

    // 2. Replica 2 (zero shared memory with Replica 1) handles /oauth/callback
    const cbRes = createMockResponse();
    await replica2.handleUpstreamCallback(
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

    // 3. Replica 3 verifies PKCE challenge and exchanges encrypted code for JWT
    expect(
      await replica3.challengeForAuthorizationCode(client, mcpAuthCode)
    ).toBe(clientChallenge);

    const tokens = await replica3.exchangeAuthorizationCode(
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

    // Replaying the same auth code on the same replica is rejected
    await expect(
      replica3.exchangeAuthorizationCode(client, mcpAuthCode)
    ).rejects.toThrow(/Invalid or expired/);

    // 4. Replica 4 verifies the resulting EdDSA JWT
    const authInfo = await replica4.verifyAccessToken(validJwt);
    expect(authInfo).toEqual({
      token: validJwt,
      clientId: 'photos-drive-mcp',
      scopes: [],
      expiresAt: Math.floor(nowMs / 1000) + 3600,
      extra: { subject: 'google-user-123' }
    });

    // Advance clock past 60s code TTL so consumed JTI pruning runs cleanly
    nowMs += 120 * 1000;
    await expect(
      replica3.challengeForAuthorizationCode(client, mcpAuthCode)
    ).rejects.toThrow(/Invalid or expired/);
  });

  it('handles upstream errors, bad/expired state, client mismatch, and rejects refresh tokens', async () => {
    const nowMs = 1_700_000_000_000;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('bad', { status: 400 }));

    const provider = new HostedOAuthProvider({
      apiUrl: 'https://api.example.com',
      publicUrl: 'https://mcp.example.com',
      jwtPublicKey: keys.publicKeyPem,
      oauthSecret: OAUTH_SECRET,
      clock: { now: () => nowMs },
      fetchFn: fetchMock
    });

    const client: OAuthClientInformationFull = {
      client_id: 'mcp-client-1',
      redirect_uris: ['http://127.0.0.1:43210/callback']
    };

    // Missing query state -> 400
    const badQuery = createMockResponse();
    await provider.handleUpstreamCallback(
      { query: {} } as unknown as Request,
      badQuery.res
    );
    expect(badQuery.getStatus()).toBe(400);

    // Invalid/tampered state -> 400
    const tamperedState = createMockResponse();
    await provider.handleUpstreamCallback(
      { query: { state: 'not-a-jwe', code: 'x' } } as unknown as Request,
      tamperedState.res
    );
    expect(tamperedState.getStatus()).toBe(400);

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
      oauthSecret: OAUTH_SECRET,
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

  it('rejects redirect_uri mismatch and wrong client_id on exchangeAuthorizationCode', async () => {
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
      oauthSecret: OAUTH_SECRET,
      clock: { now: () => nowMs },
      fetchFn: fetchMock
    });

    const client: OAuthClientInformationFull = {
      client_id: 'mcp-client-1',
      redirect_uris: ['http://127.0.0.1:43210/callback']
    };
    const otherClient: OAuthClientInformationFull = {
      client_id: 'other-client',
      redirect_uris: ['http://127.0.0.1:43210/callback']
    };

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
      provider.challengeForAuthorizationCode(otherClient, code)
    ).rejects.toThrow(/Invalid or expired/);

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
