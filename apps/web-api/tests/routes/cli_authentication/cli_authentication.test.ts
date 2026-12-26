import { randomBytes } from 'crypto';
import express from 'express';
import { importPKCS8, importSPKI, jwtVerify, SignJWT } from 'jose';
import nock from 'nock';
import request from 'supertest';
import { verifyAuthentication } from '../../../src/middlewares/authentication';
import cliAuthRouter from '../../../src/routes/cli_authentication';
import {
  CLI_LOGIN_STATE_AUDIENCE,
  safeEqual,
  sha256Base64Url,
  signCliExchangeCode,
  signCliLoginState,
  verifyCliLoginState
} from '../../../src/routes/cli_authentication/tokens';
import {
  ACCESS_TOKEN_ISSUER,
  MCP_ACCESS_TOKEN_AUDIENCE
} from '../../../src/utils/accessTokenClaims';
import { fakeAuthEnv, fakePrivateKey, fakePublicKey } from '../utils/auth';
import { setupTestEnv } from '../utils/env';

const CLI_CALLBACK_URI = 'https://api.example.com/auth/v1/cli/google/callback';
const REDIRECT_URI = 'http://127.0.0.1:54321/callback';
const CLIENT_STATE = 'client-state-1234567890';

const generateVerifier = () => randomBytes(32).toString('base64url');

describe('CLI authentication routes (stateless PKCE)', () => {
  let cleanupTestEnvFn = () => {};

  const buildApp = async () => {
    const app = express();
    app.use(await cliAuthRouter());
    app.get('/api/v1/protected', await verifyAuthentication(), (req, res) => {
      res.status(200).json({ subject: req.decodedAccessToken.id });
    });
    return app;
  };

  const mockGoogleSignIn = (subject: string) => {
    nock('https://oauth2.googleapis.com')
      .post('/token', (body) => body.redirect_uri === CLI_CALLBACK_URI)
      .reply(200, { access_token: 'google-access-token' });
    nock('https://www.googleapis.com')
      .get('/oauth2/v2/userinfo')
      .matchHeader('authorization', 'Bearer google-access-token')
      .reply(200, { id: subject });
  };

  const signState = (codeChallenge: string) =>
    signCliLoginState(
      { redirectUri: REDIRECT_URI, clientState: CLIENT_STATE, codeChallenge },
      fakePrivateKey
    );

  beforeEach(() => {
    cleanupTestEnvFn = setupTestEnv({
      ...fakeAuthEnv,
      CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI
    });
  });

  afterEach(() => {
    cleanupTestEnvFn();
    nock.cleanAll();
  });

  describe('helpers', () => {
    it('safeEqual returns false for different-length strings', () => {
      expect(safeEqual('short', 'much-longer')).toBe(false);
    });
  });

  describe('when CLI login is disabled', () => {
    it('should return 501, given no CLI_LOGIN_GOOGLE_CALLBACK_URI', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({ ...fakeAuthEnv });

      const res = await request(await buildApp()).get('/auth/v1/cli/authorize');

      expect(res.statusCode).toEqual(501);
      expect(res.body).toEqual({
        error: 'CLI / MCP login is not enabled on this server'
      });
    });
  });

  describe('GET /auth/v1/cli/authorize', () => {
    const validQuery = {
      redirect_uri: REDIRECT_URI,
      state: CLIENT_STATE,
      code_challenge: sha256Base64Url(generateVerifier()),
      code_challenge_method: 'S256'
    };

    it('should redirect to Google with a signed login state', async () => {
      const res = await request(await buildApp())
        .get('/auth/v1/cli/authorize')
        .query(validQuery);

      expect(res.statusCode).toEqual(302);
      expect(res.headers['cache-control']).toEqual('no-store');
      const location = new URL(res.headers['location']);
      expect(location.origin + location.pathname).toEqual(
        'https://accounts.google.com/o/oauth2/v2/auth'
      );
      expect(location.searchParams.get('client_id')).toEqual('fake-client-id');
      expect(location.searchParams.get('redirect_uri')).toEqual(
        CLI_CALLBACK_URI
      );
      expect(location.searchParams.get('response_type')).toEqual('code');
      expect(location.searchParams.get('scope')).toEqual('profile');
      expect(
        await verifyCliLoginState(
          location.searchParams.get('state')!,
          fakePublicKey
        )
      ).toEqual({
        redirectUri: REDIRECT_URI,
        clientState: CLIENT_STATE,
        codeChallenge: validQuery.code_challenge
      });
    });

    it.each([
      { redirect_uri: 'http://evil.com:1234/callback' },
      { redirect_uri: 'https://127.0.0.1:1234/callback' },
      { redirect_uri: 'http://localhost:1234/callback' },
      { redirect_uri: 'http://127.0.0.1:80/callback' },
      { redirect_uri: 'http://127.0.0.1:1023/callback' },
      { redirect_uri: 'http://127.0.0.1:65536/callback' },
      { redirect_uri: 'http://127.0.0.1:1234/other' },
      { redirect_uri: 'http://127.0.0.1/callback' },
      { redirect_uri: 'http://127.0.0.1:1234/callback?x=https://evil.com' },
      { state: 'short' },
      { code_challenge: 'too-short' },
      { code_challenge_method: 'plain' }
    ])('should return 400, given invalid query %p', async (override) => {
      const res = await request(await buildApp())
        .get('/auth/v1/cli/authorize')
        .query({ ...validQuery, ...override });

      expect(res.statusCode).toEqual(400);
      expect(res.headers['location']).toBeUndefined();
    });
  });

  describe('GET /auth/v1/cli/google/callback + POST /auth/v1/cli/token', () => {
    it('completes the full PKCE flow and issues a valid MCP access JWT', async () => {
      const codeVerifier = generateVerifier();
      const state = await signState(sha256Base64Url(codeVerifier));
      mockGoogleSignIn('user1');
      const app = await buildApp();

      const callbackRes = await request(app)
        .get('/auth/v1/cli/google/callback')
        .query({ code: 'google-code', state });

      expect(callbackRes.statusCode).toEqual(302);
      expect(callbackRes.headers['cache-control']).toEqual('no-store');
      const location = new URL(callbackRes.headers['location']);
      expect(location.origin + location.pathname).toEqual(REDIRECT_URI);
      expect(location.searchParams.get('state')).toEqual(CLIENT_STATE);

      const exchangeCode = location.searchParams.get('code')!;

      // Exchange code itself must NOT be accepted on protected API routes.
      const rejectedAsAccessRes = await request(app)
        .get('/api/v1/protected')
        .set('Authorization', `Bearer ${exchangeCode}`);
      expect(rejectedAsAccessRes.statusCode).toEqual(401);

      const tokenRes = await request(app).post('/auth/v1/cli/token').send({
        grant_type: 'authorization_code',
        code: exchangeCode,
        code_verifier: codeVerifier,
        redirect_uri: REDIRECT_URI
      });

      expect(tokenRes.statusCode).toEqual(200);
      expect(tokenRes.headers['cache-control']).toEqual('no-store');
      expect(tokenRes.body).toEqual({
        access_token: expect.any(String),
        token_type: 'Bearer',
        expires_in: 3600
      });

      const { payload } = await jwtVerify(
        tokenRes.body.access_token,
        await importSPKI(fakePublicKey, 'EdDSA'),
        {
          issuer: ACCESS_TOKEN_ISSUER,
          audience: MCP_ACCESS_TOKEN_AUDIENCE
        }
      );
      expect(payload.sub).toEqual('user1');

      // Resulting access token works on protected API routes.
      const protectedRes = await request(app)
        .get('/api/v1/protected')
        .set('Authorization', `Bearer ${tokenRes.body.access_token}`);
      expect(protectedRes.statusCode).toEqual(200);
      expect(protectedRes.body).toEqual({ subject: 'user1' });

      // Replaying the same exchange code is rejected.
      const replayRes = await request(app).post('/auth/v1/cli/token').send({
        grant_type: 'authorization_code',
        code: exchangeCode,
        code_verifier: codeVerifier,
        redirect_uri: REDIRECT_URI
      });
      expect(replayRes.statusCode).toEqual(400);
      expect(replayRes.body).toEqual({ error: 'invalid_grant' });
    });

    it('should return 400 on callback when state is missing, invalid, or wrong audience', async () => {
      const app = await buildApp();

      expect(
        (
          await request(app)
            .get('/auth/v1/cli/google/callback')
            .query({ code: 'google-code' })
        ).statusCode
      ).toEqual(400);

      expect(
        (
          await request(app)
            .get('/auth/v1/cli/google/callback')
            .query({ code: 'google-code', state: 'not-a-jwt' })
        ).statusCode
      ).toEqual(400);

      const wrongAudToken = await new SignJWT({})
        .setProtectedHeader({ alg: 'EdDSA' })
        .setIssuer(ACCESS_TOKEN_ISSUER)
        .setAudience('Photos-Drive-WebUI')
        .setExpirationTime('1h')
        .sign(await importPKCS8(fakePrivateKey, 'EdDSA'));

      expect(
        (
          await request(app)
            .get('/auth/v1/cli/google/callback')
            .query({ code: 'google-code', state: wrongAudToken })
        ).statusCode
      ).toEqual(400);

      const badRedirectState = await new SignJWT({
        rdr: 'https://evil.com/callback',
        cst: CLIENT_STATE,
        cch: 'challenge'
      })
        .setProtectedHeader({ alg: 'EdDSA' })
        .setIssuer(ACCESS_TOKEN_ISSUER)
        .setAudience(CLI_LOGIN_STATE_AUDIENCE)
        .setExpirationTime('1h')
        .sign(await importPKCS8(fakePrivateKey, 'EdDSA'));

      expect(
        (
          await request(app)
            .get('/auth/v1/cli/google/callback')
            .query({ code: 'google-code', state: badRedirectState })
        ).statusCode
      ).toEqual(400);
    });

    it('should redirect with access_denied when user cancels or is not allowed', async () => {
      const state = await signState(sha256Base64Url(generateVerifier()));

      const cancelledRes = await request(await buildApp())
        .get('/auth/v1/cli/google/callback')
        .query({ error: 'access_denied', state });
      expect(cancelledRes.statusCode).toEqual(302);
      const cancelledUrl = new URL(cancelledRes.headers['location']);
      expect(cancelledUrl.searchParams.get('error')).toEqual('access_denied');
      expect(cancelledUrl.searchParams.get('code')).toBeNull();

      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI,
        ACCESS_TOKEN_ALLOWED_SUBJECT: 'allowed-user'
      });
      mockGoogleSignIn('other-user');

      const forbiddenRes = await request(await buildApp())
        .get('/auth/v1/cli/google/callback')
        .query({ code: 'google-code', state });
      expect(forbiddenRes.statusCode).toEqual(302);
      const forbiddenUrl = new URL(forbiddenRes.headers['location']);
      expect(forbiddenUrl.searchParams.get('error')).toEqual('access_denied');
      expect(forbiddenUrl.searchParams.get('code')).toBeNull();
    });

    it('should redirect with server_error when Google exchange fails', async () => {
      const state = await signState(sha256Base64Url(generateVerifier()));
      nock('https://oauth2.googleapis.com').post('/token').reply(400);

      const res = await request(await buildApp())
        .get('/auth/v1/cli/google/callback')
        .query({ code: 'google-code', state });

      expect(res.statusCode).toEqual(302);
      const location = new URL(res.headers['location']);
      expect(location.searchParams.get('error')).toEqual('server_error');
    });

    it.each([
      {},
      { grant_type: 'refresh_token', refresh_token: 'abc' },
      {
        grant_type: 'authorization_code',
        code: 'abc',
        code_verifier: 'too-short',
        redirect_uri: REDIRECT_URI
      },
      {
        grant_type: 'authorization_code',
        code: 'abc',
        code_verifier: generateVerifier(),
        redirect_uri: 'https://evil.com/callback'
      }
    ])('POST /token returns 400 invalid_request for %p', async (body) => {
      const res = await request(await buildApp())
        .post('/auth/v1/cli/token')
        .send(body);

      expect(res.statusCode).toEqual(400);
      expect(res.body).toEqual({ error: 'invalid_request' });
    });

    it('POST /token rejects invalid code, redirect mismatch, wrong PKCE verifier, and disallowed user', async () => {
      const verifier = generateVerifier();
      const validCode = await signCliExchangeCode(
        {
          subject: 'user1',
          redirectUri: REDIRECT_URI,
          codeChallenge: sha256Base64Url(verifier)
        },
        fakePrivateKey
      );
      const app = await buildApp();

      // Invalid signature / malformed JWT
      expect(
        (
          await request(app).post('/auth/v1/cli/token').send({
            grant_type: 'authorization_code',
            code: 'not-a-valid-jwt',
            code_verifier: verifier,
            redirect_uri: REDIRECT_URI
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Redirect URI mismatch
      expect(
        (
          await request(app).post('/auth/v1/cli/token').send({
            grant_type: 'authorization_code',
            code: validCode,
            code_verifier: verifier,
            redirect_uri: 'http://127.0.0.1:44444/callback'
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Wrong PKCE code_verifier
      expect(
        (
          await request(app).post('/auth/v1/cli/token').send({
            grant_type: 'authorization_code',
            code: validCode,
            code_verifier: generateVerifier(),
            redirect_uri: REDIRECT_URI
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Disallowed subject (ex: allow-list changed after callback)
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI,
        ACCESS_TOKEN_ALLOWED_SUBJECT: 'someone-else'
      });
      const restrictedApp = await buildApp();
      expect(
        (
          await request(restrictedApp).post('/auth/v1/cli/token').send({
            grant_type: 'authorization_code',
            code: validCode,
            code_verifier: verifier,
            redirect_uri: REDIRECT_URI
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });
    });

    it('POST /token prunes expired consumed JTIs on subsequent requests', async () => {
      const verifier1 = generateVerifier();
      const code1 = await signCliExchangeCode(
        {
          subject: 'user1',
          redirectUri: REDIRECT_URI,
          codeChallenge: sha256Base64Url(verifier1)
        },
        fakePrivateKey
      );
      const app = await buildApp();

      const firstRes = await request(app).post('/auth/v1/cli/token').send({
        grant_type: 'authorization_code',
        code: code1,
        code_verifier: verifier1,
        redirect_uri: REDIRECT_URI
      });
      expect(firstRes.statusCode).toEqual(200);

      // Advance Date.now past the 60s expiry so pruneConsumedJtis deletes code1's JTI.
      const realNow = Date.now;
      jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 120_000);
      try {
        const verifier2 = generateVerifier();
        const code2 = await signCliExchangeCode(
          {
            subject: 'user1',
            redirectUri: REDIRECT_URI,
            codeChallenge: sha256Base64Url(verifier2)
          },
          fakePrivateKey
        );
        const secondRes = await request(app).post('/auth/v1/cli/token').send({
          grant_type: 'authorization_code',
          code: code2,
          code_verifier: verifier2,
          redirect_uri: REDIRECT_URI
        });
        expect(secondRes.statusCode).toEqual(200);
      } finally {
        jest.restoreAllMocks();
      }
    });
  });

  describe('hosted MCP callback allowlist (CLI_LOGIN_ALLOWED_REDIRECT_URIS)', () => {
    const HOSTED_CALLBACK_URI =
      'https://mcp.photos-drive.example.com/oauth/callback';

    it('completes the full PKCE flow for an allowlisted hosted HTTPS callback URI', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI,
        CLI_LOGIN_ALLOWED_REDIRECT_URIS: ` ${HOSTED_CALLBACK_URI} , https://staging-mcp.example.com/oauth/callback `
      });

      const codeVerifier = generateVerifier();
      const codeChallenge = sha256Base64Url(codeVerifier);
      const jweSizedState = `eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..${'a'.repeat(400)}.${'b'.repeat(43)}`;
      const app = await buildApp();

      // 1. Authorize with allowlisted hosted callback URI and compact JWE state succeeds.
      const authRes = await request(app).get('/auth/v1/cli/authorize').query({
        redirect_uri: HOSTED_CALLBACK_URI,
        state: jweSizedState,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256'
      });
      expect(authRes.statusCode).toEqual(302);
      const googleRedirect = new URL(authRes.headers['location']);
      const signedState = googleRedirect.searchParams.get('state')!;

      // Unlisted HTTPS callback URI is still rejected.
      const unlistedRes = await request(app)
        .get('/auth/v1/cli/authorize')
        .query({
          redirect_uri: 'https://evil.example.com/oauth/callback',
          state: jweSizedState,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256'
        });
      expect(unlistedRes.statusCode).toEqual(400);

      // 2. Google callback redirects back to the hosted MCP callback URI.
      mockGoogleSignIn('user1');
      const callbackRes = await request(app)
        .get('/auth/v1/cli/google/callback')
        .query({ code: 'google-code', state: signedState });
      expect(callbackRes.statusCode).toEqual(302);
      const hostedRedirect = new URL(callbackRes.headers['location']);
      expect(hostedRedirect.origin + hostedRedirect.pathname).toEqual(
        HOSTED_CALLBACK_URI
      );
      expect(hostedRedirect.searchParams.get('state')).toEqual(jweSizedState);

      // 3. Token exchange succeeds for the allowlisted hosted callback URI.
      const tokenRes = await request(app)
        .post('/auth/v1/cli/token')
        .send({
          grant_type: 'authorization_code',
          code: hostedRedirect.searchParams.get('code'),
          code_verifier: codeVerifier,
          redirect_uri: HOSTED_CALLBACK_URI
        });
      expect(tokenRes.statusCode).toEqual(200);
      expect(tokenRes.body.token_type).toEqual('Bearer');
    });

    it.each([
      'not-a-url',
      'http://mcp.example.com/oauth/callback',
      'https://mcp.example.com/oauth/callback?foo=bar',
      'https://mcp.example.com/oauth/callback#frag'
    ])(
      'rejects invalid CLI_LOGIN_ALLOWED_REDIRECT_URIS entry %s',
      async (badUri) => {
        cleanupTestEnvFn();
        cleanupTestEnvFn = setupTestEnv({
          ...fakeAuthEnv,
          CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI,
          CLI_LOGIN_ALLOWED_REDIRECT_URIS: badUri
        });

        await expect(buildApp()).rejects.toThrow();
      }
    );
  });
});
