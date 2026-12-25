import express from 'express';
import rateLimit from 'express-rate-limit';
import request from 'supertest';
import { verifyAuthentication } from '../../src/middlewares/authentication';
import {
  CLI_EXCHANGE_CODE_AUDIENCE,
  CLI_LOGIN_STATE_AUDIENCE
} from '../../src/routes/cli_authentication/tokens';
import { MCP_ACCESS_TOKEN_AUDIENCE } from '../../src/utils/accessTokenClaims';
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
      (_req, res) => {
        res.send('OK');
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
    expect(res.text).toEqual('OK');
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
    { audience: CLI_LOGIN_STATE_AUDIENCE, issuer: 'Photos-Drive-WebApi' },
    { audience: CLI_EXCHANGE_CODE_AUDIENCE, issuer: 'Photos-Drive-WebApi' },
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
