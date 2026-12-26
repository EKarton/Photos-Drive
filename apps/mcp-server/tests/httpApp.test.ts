import { generateKeyPairSync } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { PhotosDriveClient } from '../src/api/photosDriveClient.js';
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

describe('Hosted Streamable HTTP MCP App (Resource Server)', () => {
  const keys = createEd25519KeyPair();
  const nowMs = Date.now();

  const createTestApp = () => {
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
      trustProxyHops: 1,
      allowedHosts: ['127.0.0.1', 'localhost'],
      allowedOrigins: ['https://claude.ai']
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

    const app = createHostedMcpApp({
      config,
      apiClient,
      textEmbedder,
      clock: { now: () => nowMs }
    });

    return { app, apiClient, textEmbedder };
  };

  it('serves /health, RFC 9728 PRM pointing to Web API, 401 on unauthenticated /mcp, 405 on GET/DELETE, and CORS allowlist', async () => {
    const { app } = createTestApp();

    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    const prm = await request(app).get(
      '/.well-known/oauth-protected-resource/mcp'
    );
    expect(prm.status).toBe(200);
    expect(prm.body).toEqual({
      resource: 'http://127.0.0.1:3001/mcp',
      authorization_servers: ['https://api.example.com'],
      resource_name: 'Photos Drive MCP',
      bearer_methods_supported: ['header']
    });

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
      .set('Origin', 'https://claude.ai');
    expect(allowedCors.headers['access-control-allow-origin']).toBe(
      'https://claude.ai'
    );

    const blockedCors = await request(app)
      .options('/mcp')
      .set('Origin', 'https://evil.example.com');
    expect(blockedCors.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('verifies EdDSA Bearer JWTs and isolates per-request tokens across users', async () => {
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

    const { app, apiClient, textEmbedder } = createTestApp();

    // 1. Authenticated tools/list exposes hosted tools (omits local sign_in/sign_out)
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

    // 2. auth_status reports signedIn=true with expiry from Bearer JWT
    const statusRes = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${tokenUserA}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 2,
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

    // 3. Per-request token isolation between User A and User B
    vi.mocked(apiClient.vectorSearchMediaItems).mockResolvedValue({
      mediaItems: []
    });

    const callA = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${tokenUserA}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 3,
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
        id: 4,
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
