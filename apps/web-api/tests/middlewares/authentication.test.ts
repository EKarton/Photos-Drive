import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { importPKCS8, SignJWT } from 'jose';
import request from 'supertest';
import { verifyAuthentication } from '../../src/middlewares/authentication';
import {
  OAUTH_EXCHANGE_CODE_AUDIENCE,
  OAUTH_LOGIN_STATE_AUDIENCE
} from '../../src/routes/authentication/tokens';
import {
  ACCESS_TOKEN_ISSUER,
  MCP_ACCESS_TOKEN_AUDIENCE,
  WEB_UI_ACCESS_TOKEN_AUDIENCE
} from '../../src/utils/accessTokenClaims';
import {
  fakeAuthEnv,
  fakePrivateKey,
  generateTestToken
} from '../routes/utils/auth';
import { setupTestEnv } from '../routes/utils/env';

describe('verifyAuthentication()', () => {
  let cleanupTestEnvFn = () => {};

  const createTestApp = async () => {
    const app = express();
    app.get(
      '/api/v1/protected-resource',
      rateLimit({ windowMs: 15 * 60 * 1000, max: 100 }),
      await verifyAuthentication(),
      (req, res) => {
        res.json(req.decodedAccessToken);
      }
    );
    return app;
  };

  beforeEach(() => {
    cleanupTestEnvFn = setupTestEnv({ ...fakeAuthEnv });
  });

  afterEach(() => {
    cleanupTestEnvFn();
  });

  it('should return 200, given correct access token', async () => {
    const token = await generateTestToken();
    const app = await createTestApp();

    const res = await request(app)
      .get('/api/v1/protected-resource')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toEqual(200);
    expect(res.body).toEqual({
      id: '',
      audience: WEB_UI_ACCESS_TOKEN_AUDIENCE
    });
  });

  it('extracts array audience and picture claim when present', async () => {
    const secretKey = await importPKCS8(fakePrivateKey, 'EdDSA');
    const token = await new SignJWT({
      picture: 'https://lh4.googleusercontent.com/avatar.jpg'
    })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuedAt()
      .setIssuer(ACCESS_TOKEN_ISSUER)
      .setAudience([WEB_UI_ACCESS_TOKEN_AUDIENCE])
      .setSubject('user-array-aud')
      .setExpirationTime('1h')
      .sign(secretKey);

    const app = await createTestApp();
    const res = await request(app)
      .get('/api/v1/protected-resource')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toEqual(200);
    expect(res.body).toEqual({
      id: 'user-array-aud',
      audience: WEB_UI_ACCESS_TOKEN_AUDIENCE,
      picture: 'https://lh4.googleusercontent.com/avatar.jpg'
    });
  });

  it('should return 200, given access token minted for the MCP server', async () => {
    const token = await generateTestToken(
      fakePrivateKey,
      MCP_ACCESS_TOKEN_AUDIENCE
    );
    const app = await createTestApp();

    const res = await request(app)
      .get('/api/v1/protected-resource')
      .set('Authorization', `Bearer ${token}`);

    expect(res.statusCode).toEqual(200);
  });

  it.each([
    { audience: OAUTH_LOGIN_STATE_AUDIENCE, issuer: 'Photos-Drive-WebApi' },
    { audience: OAUTH_EXCHANGE_CODE_AUDIENCE, issuer: 'Photos-Drive-WebApi' },
    { audience: 'http://localhost:3000', issuer: 'Photos-Drive-WebApi' },
    { audience: MCP_ACCESS_TOKEN_AUDIENCE, issuer: 'Someone-Else' }
  ])(
    'should return 401, given token with unexpected claims %p',
    async ({ audience, issuer }) => {
      const token = await generateTestToken(fakePrivateKey, audience, issuer);
      const app = await createTestApp();

      const res = await request(app)
        .get('/api/v1/protected-resource')
        .set('Authorization', `Bearer ${token}`);

      expect(res.statusCode).toEqual(401);
      expect(res.body.error).toEqual('Invalid access token');
    }
  );

  it('should return 401 with error message, given no access token', async () => {
    const app = await createTestApp();

    const res = await request(app).get('/api/v1/protected-resource');

    expect(res.statusCode).toEqual(401);
    expect(res.body.error).toEqual('Missing access token');
  });

  it('should return 401 with error message, given invalid access token', async () => {
    const app = await createTestApp();

    const res = await request(app)
      .get('/api/v1/protected-resource')
      .set('Authorization', `Bearer 1234`);

    expect(res.statusCode).toEqual(401);
    expect(res.body.error).toEqual('Invalid access token');
  });
});
