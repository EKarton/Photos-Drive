import express from 'express';
import { importPKCS8, SignJWT } from 'jose';
import request from 'supertest';
import authRouter from '../../../src/routes/authentication';
import {
  ACCESS_TOKEN_ISSUER,
  MCP_ACCESS_TOKEN_AUDIENCE,
  WEB_UI_ACCESS_TOKEN_AUDIENCE
} from '../../../src/utils/accessTokenClaims';
import { fakeAuthEnv, fakePrivateKey } from '../utils/auth';
import { setupTestEnv } from '../utils/env';

describe('GET /api/v1/auth/me', () => {
  let cleanupTestEnvFn = () => {};

  const signToken = async (opts: {
    subject?: string;
    audience?: string;
    picture?: string;
  }) => {
    const secretKey = await importPKCS8(fakePrivateKey, 'EdDSA');
    const claims: Record<string, unknown> = {};
    if (opts.picture) {
      claims.picture = opts.picture;
    }
    return await new SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuedAt()
      .setIssuer(ACCESS_TOKEN_ISSUER)
      .setAudience(opts.audience ?? WEB_UI_ACCESS_TOKEN_AUDIENCE)
      .setSubject(opts.subject ?? 'user-123')
      .setExpirationTime('1h')
      .sign(secretKey);
  };

  beforeEach(() => {
    cleanupTestEnvFn = setupTestEnv({
      ...fakeAuthEnv,
      ACCESS_TOKEN_ALLOWED_SUBJECT: 'user-123',
      MAPBOX_API_TOKEN: 'pk.test-mapbox-token'
    });
  });

  afterEach(() => {
    cleanupTestEnvFn();
  });

  it('returns userId, userProfileUrl, and mapboxApiToken for Web UI tokens', async () => {
    const app = express();
    app.use(await authRouter());

    const token = await signToken({
      subject: 'user-123',
      audience: WEB_UI_ACCESS_TOKEN_AUDIENCE,
      picture: 'https://lh4.googleusercontent.com/avatar.jpg'
    });

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toEqual(200);
    expect(res.headers['cache-control']).toEqual('no-store');
    expect(res.body).toEqual({
      userId: 'user-123',
      userProfileUrl: 'https://lh4.googleusercontent.com/avatar.jpg',
      mapboxApiToken: 'pk.test-mapbox-token'
    });
  });

  it('defaults userProfileUrl to empty string when picture claim is absent', async () => {
    const app = express();
    app.use(await authRouter());

    const token = await signToken({
      subject: 'user-123',
      audience: WEB_UI_ACCESS_TOKEN_AUDIENCE
    });

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toEqual(200);
    expect(res.body).toEqual({
      userId: 'user-123',
      userProfileUrl: '',
      mapboxApiToken: 'pk.test-mapbox-token'
    });
  });

  it('omits mapboxApiToken for MCP access tokens', async () => {
    const app = express();
    app.use(await authRouter());

    const token = await signToken({
      subject: 'user-123',
      audience: MCP_ACCESS_TOKEN_AUDIENCE
    });

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toEqual(200);
    expect(res.body).toEqual({
      userId: 'user-123',
      userProfileUrl: ''
    });
    expect(res.body.mapboxApiToken).toBeUndefined();
  });

  it('returns 401 when unauthenticated and 403 when subject is not allowed', async () => {
    const app = express();
    app.use(await authRouter());

    const unauthRes = await request(app).get('/api/v1/auth/me');
    expect(unauthRes.statusCode).toEqual(401);

    const forbiddenToken = await signToken({ subject: 'other-user' });
    const forbiddenRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${forbiddenToken}`);
    expect(forbiddenRes.statusCode).toEqual(403);
  });
});
