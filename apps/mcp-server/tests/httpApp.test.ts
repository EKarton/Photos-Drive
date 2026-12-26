import { generateKeyPairSync } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { PhotosDriveClient } from '../src/api/photosDriveClient.js';
import { HostedOAuthProvider } from '../src/auth/hostedOAuthProvider.js';
import {
  computeCodeChallenge,
  generateCodeVerifier
} from '../src/auth/pkce.js';
import type { HttpConfig } from '../src/config.js';
import type { TextEmbedder } from '../src/embeddings/textEmbedder.js';
import { createHostedMcpApp } from '../src/httpApp.js';

function createEd25519KeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString()
  };
}

async function signAccessToken(
  privateKeyPem: string,
  subject: string,
  nowMs: number
): Promise<string> {
  const key = await importPKCS8(privateKeyPem, 'EdDSA');
  const nowSec = Math.floor(nowMs / 1000);
  return await new SignJWT()
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt(nowSec)
    .setIssuer('Photos-Drive')
    .setAudience('Photos-Drive-Mcp')
    .setSubject(subject)
    .setExpirationTime(nowSec + 3600)
    .sign(key);
}

function parseSseOrJson(res: request.Response): unknown {
  if (res.headers['content-type']?.includes('text/event-stream')) {
    const dataLine = res.text
      .split('\n')
      .find((line) => line.startsWith('data: '));
    return JSON.parse(dataLine!.slice('data: '.length));
  }
  return res.body;
}

describe('Hosted Streamable HTTP MCP App', () => {
  const keys = createEd25519KeyPair();
  const nowMs = Date.now();

  const createTestApp = (fetchFn?: typeof fetch) => {
    const config: HttpConfig = {
      transport: 'http',
      apiUrl: 'https://api.example.com',
      modelCacheDir: '/tmp/models',
      clipModel: 'Xenova/clip-vit-large-patch14',
      clipDtype: 'fp32',
      port: 3001,
      httpHost: '127.0.0.1',
      publicUrl: 'http://127.0.0.1:3001',
      jwtPublicKey: keys.publicKeyPem,
      oauthSecret: 'test-oauth-secret-at-least-32-chars-long-0123456789',
      trustProxyHops: 1,
      allowedHosts: ['127.0.0.1', 'localhost'],
      allowedRedirectOrigins: []
    };

    const apiClient = {
      listAlbums: vi.fn(),
      getAlbumDetails: vi.fn(),
      searchMediaItems: vi.fn(),
      vectorSearchMediaItems: vi.fn(),
      getMediaItemDetails: vi.fn(),
      getMediaItemImage: vi.fn()
    } as unknown as PhotosDriveClient;

    const textEmbedder: TextEmbedder = {
      embedText: vi.fn().mockResolvedValue([0.1, 0.2, 0.3])
    };

    const clock = { now: () => nowMs };
    const oauthProvider = fetchFn
      ? new HostedOAuthProvider({
          apiUrl: config.apiUrl,
          publicUrl: config.publicUrl,
          jwtPublicKey: config.jwtPublicKey,
          oauthSecret: config.oauthSecret,
          clock,
          fetchFn
        })
      : undefined;

    const app = createHostedMcpApp({
      config,
      apiClient,
      textEmbedder,
      clock,
      oauthProvider
    });

    return { app, apiClient, textEmbedder };
  };

  it('serves /health, OAuth metadata, 401 on unauthenticated /mcp, and 405 on GET/DELETE /mcp', async () => {
    const { app } = createTestApp();

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    const prm = await request(app).get(
      '/.well-known/oauth-protected-resource/mcp'
    );
    expect(prm.status).toBe(200);
    expect(prm.body.resource).toBe('http://127.0.0.1:3001/mcp');
    expect(prm.body.authorization_servers).toEqual(['http://127.0.0.1:3001/']);

    const asMeta = await request(app).get(
      '/.well-known/oauth-authorization-server'
    );
    expect(asMeta.status).toBe(200);
    expect(asMeta.body.authorization_endpoint).toBe(
      'http://127.0.0.1:3001/authorize'
    );
    expect(asMeta.body.token_endpoint).toBe('http://127.0.0.1:3001/token');
    expect(asMeta.body.registration_endpoint).toBe(
      'http://127.0.0.1:3001/register'
    );

    const unauth = await request(app)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(unauth.status).toBe(401);
    expect(unauth.headers['www-authenticate']).toContain(
      '/.well-known/oauth-protected-resource/mcp'
    );

    expect((await request(app).get('/mcp')).status).toBe(405);
    expect((await request(app).delete('/mcp')).status).toBe(405);

    const allowedCors = await request(app)
      .options('/mcp')
      .set('Origin', 'http://127.0.0.1:3001');
    expect(allowedCors.headers['access-control-allow-origin']).toBe(
      'http://127.0.0.1:3001'
    );

    const blockedCors = await request(app)
      .options('/mcp')
      .set('Origin', 'https://evil.example.com');
    expect(blockedCors.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('runs end-to-end OAuth 2.1 DCR + PKCE login and isolates per-request Bearer tokens', async () => {
    const tokenUserA = await signAccessToken(
      keys.privateKeyPem,
      'user-a',
      nowMs
    );
    const tokenUserB = await signAccessToken(
      keys.privateKeyPem,
      'user-b',
      nowMs
    );

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: tokenUserA,
          token_type: 'Bearer',
          expires_in: 3600
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const { app, apiClient, textEmbedder } = createTestApp(fetchMock);

    // 1. Dynamic Client Registration
    const regRes = await request(app)
      .post('/register')
      .send({
        client_name: 'Test MCP Client',
        redirect_uris: ['http://127.0.0.1:54321/callback'],
        token_endpoint_auth_method: 'none'
      });
    expect(regRes.status).toBe(201);
    const clientId = regRes.body.client_id as string;

    // 2. Client starts /authorize with PKCE
    const clientVerifier = generateCodeVerifier();
    const clientChallenge = computeCodeChallenge(clientVerifier);
    const authRes = await request(app).get('/authorize').query({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: 'http://127.0.0.1:54321/callback',
      state: 'client-state-123',
      code_challenge: clientChallenge,
      code_challenge_method: 'S256'
    });
    expect(authRes.status).toBe(302);
    const upstreamState = new URL(authRes.headers['location']).searchParams.get(
      'state'
    )!;

    // 3. Web API redirects back to /oauth/callback
    const cbRes = await request(app).get('/oauth/callback').query({
      state: upstreamState,
      code: 'upstream-web-api-code'
    });
    expect(cbRes.status).toBe(302);
    const clientRedirect = new URL(cbRes.headers['location']);
    expect(clientRedirect.searchParams.get('state')).toBe('client-state-123');
    const authCode = clientRedirect.searchParams.get('code')!;

    // 4. Client exchanges code + verifier at /token
    const tokenRes = await request(app).post('/token').type('form').send({
      grant_type: 'authorization_code',
      client_id: clientId,
      code: authCode,
      code_verifier: clientVerifier,
      redirect_uri: 'http://127.0.0.1:54321/callback'
    });
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.body.access_token).toBe(tokenUserA);

    // 5. Authenticated MCP tools/list exposes hosted tools (omits local sign_in/sign_out)
    const listRes = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${tokenUserA}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(listRes.status).toBe(200);
    const listPayload = parseSseOrJson(listRes) as {
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = listPayload.result.tools.map((t) => t.name);
    expect(toolNames).toContain('auth_status');
    expect(toolNames).toContain('search_photos_by_text');
    expect(toolNames).not.toContain('sign_in');
    expect(toolNames).not.toContain('sign_out');

    // 5b. auth_status reports signedIn=true with expiry from Bearer JWT
    const statusRes = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${tokenUserA}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'auth_status', arguments: {} }
      });
    expect(statusRes.status).toBe(200);
    const statusPayload = parseSseOrJson(statusRes) as {
      result: { content: Array<{ text: string }> };
    };
    const statusJson = JSON.parse(statusPayload.result.content[0]!.text);
    expect(statusJson.signedIn).toBe(true);
    expect(statusJson.apiUrl).toBe('https://api.example.com');
    expect(statusJson.remainingSeconds).toBeGreaterThan(3500);

    // 6. Per-request token isolation between User A and User B
    vi.mocked(apiClient.vectorSearchMediaItems).mockResolvedValue({
      mediaItems: []
    });

    const callA = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${tokenUserA}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'search_photos_by_text', arguments: { query: 'beach' } }
      });
    expect(callA.status).toBe(200);

    const callB = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${tokenUserB}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'search_photos_by_text', arguments: { query: 'ramen' } }
      });
    expect(callB.status).toBe(200);

    expect(textEmbedder.embedText).toHaveBeenCalledWith('beach');
    expect(textEmbedder.embedText).toHaveBeenCalledWith('ramen');
    expect(apiClient.vectorSearchMediaItems).toHaveBeenNthCalledWith(
      1,
      tokenUserA,
      expect.objectContaining({ queryEmbedding: [0.1, 0.2, 0.3] })
    );
    expect(apiClient.vectorSearchMediaItems).toHaveBeenNthCalledWith(
      2,
      tokenUserB,
      expect.objectContaining({ queryEmbedding: [0.1, 0.2, 0.3] })
    );
  });
});
