import { randomBytes } from 'crypto';
import express from 'express';
import { importPKCS8, importSPKI, jwtVerify, SignJWT } from 'jose';
import nock from 'nock';
import request from 'supertest';
import { verifyAuthentication } from '../../../src/middlewares/authentication';
import authRouter from '../../../src/routes/authentication';
import cliAuthRouter from '../../../src/routes/cli_authentication';
import {
  CLI_LOGIN_STATE_AUDIENCE,
  CLI_OAUTH_CLIENT_ID,
  getWebUiRedirectUri,
  isAllowedOAuthRedirectUri,
  redirectUriMatches,
  safeEqual,
  sha256Base64Url,
  signCliExchangeCode,
  signCliLoginState,
  verifyCliExchangeCode,
  verifyCliLoginState,
  verifyMcpOAuthClient,
  WEB_UI_OAUTH_CLIENT_ID
} from '../../../src/routes/cli_authentication/tokens';
import {
  ACCESS_TOKEN_ISSUER,
  MCP_ACCESS_TOKEN_AUDIENCE,
  WEB_UI_ACCESS_TOKEN_AUDIENCE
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
        error: 'OAuth / CLI / MCP login is not enabled on this server'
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

  describe('stateless MCP OAuth 2.1 Authorization Server', () => {
    it('validates redirect URIs and RFC 8252 loopback port relaxation', () => {
      expect(isAllowedOAuthRedirectUri('not-a-url')).toBe(false);
      expect(isAllowedOAuthRedirectUri('https://claude.ai/cb#frag')).toBe(
        false
      );
      expect(isAllowedOAuthRedirectUri('ftp://example.com/cb')).toBe(false);
      expect(isAllowedOAuthRedirectUri('http://evil.example.com/cb')).toBe(
        false
      );
      expect(isAllowedOAuthRedirectUri('http://127.0.0.1:4321/cb')).toBe(true);
      expect(isAllowedOAuthRedirectUri('http://localhost:4321/cb')).toBe(true);
      expect(
        isAllowedOAuthRedirectUri('https://claude.ai/cb', ['https://claude.ai'])
      ).toBe(true);
      expect(
        isAllowedOAuthRedirectUri('https://other.ai/cb', ['https://claude.ai'])
      ).toBe(false);

      expect(
        redirectUriMatches('https://claude.ai/cb', 'https://claude.ai/cb')
      ).toBe(true);
      expect(
        redirectUriMatches(
          'http://127.0.0.1:55555/cb',
          'http://127.0.0.1:44444/cb'
        )
      ).toBe(true);
      expect(
        redirectUriMatches('https://claude.ai/cb', 'https://claude.ai/other')
      ).toBe(false);
      expect(redirectUriMatches('not-a-url', 'http://127.0.0.1:44444/cb')).toBe(
        false
      );
    });

    it('serves RFC 8414 metadata, supports CORS allowlist, and runs end-to-end public + confidential flows', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI,
        CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS: 'https://claude.ai'
      });

      const app = await buildApp();

      // 1. Metadata + CORS allow/block
      const metaAllowed = await request(app)
        .get('/.well-known/oauth-authorization-server')
        .set('Origin', 'https://claude.ai');
      expect(metaAllowed.statusCode).toEqual(200);
      expect(metaAllowed.headers['access-control-allow-origin']).toEqual(
        'https://claude.ai'
      );
      expect(metaAllowed.body).toEqual({
        issuer: 'https://api.example.com',
        authorization_endpoint:
          'https://api.example.com/auth/v1/oauth/authorize',
        token_endpoint: 'https://api.example.com/auth/v1/oauth/token',
        registration_endpoint: 'https://api.example.com/auth/v1/oauth/register',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        code_challenge_methods_supported: ['S256']
      });

      const metaBlocked = await request(app)
        .get('/.well-known/oauth-authorization-server')
        .set('Origin', 'https://evil.example.com');
      expect(
        metaBlocked.headers['access-control-allow-origin']
      ).toBeUndefined();

      // 2. Register confidential client (stateless EdDSA client_id + scrypt client_secret)
      const regRes = await request(app)
        .post('/auth/v1/mcp/register')
        .send({
          client_name: 'Claude Web',
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
          token_endpoint_auth_method: 'client_secret_post'
        });
      expect(regRes.statusCode).toEqual(201);
      expect(regRes.body.client_id).toEqual(expect.any(String));
      expect(regRes.body.client_secret).toEqual(expect.any(String));

      const clientId = regRes.body.client_id as string;
      const clientSecret = regRes.body.client_secret as string;
      const codeVerifier = generateVerifier();
      const codeChallenge = sha256Base64Url(codeVerifier);

      // 3. Authorize (omitting redirect_uri defaults to the single registered URI)
      const authRes = await request(app).get('/auth/v1/mcp/authorize').query({
        response_type: 'code',
        client_id: clientId,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256'
      });
      expect(authRes.statusCode).toEqual(302);
      const googleRedirect = new URL(authRes.headers['location']);
      const signedState = googleRedirect.searchParams.get('state')!;

      // 4. Google callback on a brand new Express app instance (proves 100% stateless!)
      mockGoogleSignIn('user1');
      const replicaApp = await buildApp();
      const cbRes = await request(replicaApp)
        .get('/auth/v1/cli/google/callback')
        .query({ code: 'google-code', state: signedState });
      expect(cbRes.statusCode).toEqual(302);
      const clientRedirect = new URL(cbRes.headers['location']);
      expect(clientRedirect.origin + clientRedirect.pathname).toEqual(
        'https://claude.ai/api/mcp/auth_callback'
      );
      expect(clientRedirect.searchParams.get('state')).toBeNull();
      const exchangeCode = clientRedirect.searchParams.get('code')!;

      // MCP OAuth code cannot be redeemed on the local /auth/v1/cli/token endpoint
      const wrongEndpointRes = await request(replicaApp)
        .post('/auth/v1/cli/token')
        .send({
          grant_type: 'authorization_code',
          code: exchangeCode,
          code_verifier: codeVerifier,
          redirect_uri: REDIRECT_URI
        });
      expect(wrongEndpointRes.statusCode).toEqual(400);

      // Wrong client_secret rejected
      const badSecretRes = await request(replicaApp)
        .post('/auth/v1/mcp/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: 'wrong-secret',
          code: exchangeCode,
          code_verifier: codeVerifier,
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback'
        });
      expect(badSecretRes.statusCode).toEqual(400);
      expect(badSecretRes.body).toEqual({ error: 'invalid_client' });

      // 5. Valid form-urlencoded token exchange on another replica succeeds
      const tokenRes = await request(replicaApp)
        .post('/auth/v1/mcp/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          code: exchangeCode,
          code_verifier: codeVerifier,
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback'
        });
      expect(tokenRes.statusCode).toEqual(200);
      expect(tokenRes.body.token_type).toEqual('Bearer');

      // Resulting JWT works on protected API routes
      const protectedRes = await request(replicaApp)
        .get('/api/v1/protected')
        .set('Authorization', `Bearer ${tokenRes.body.access_token}`);
      expect(protectedRes.statusCode).toEqual(200);
      expect(protectedRes.body).toEqual({ subject: 'user1' });

      // Replaying the same code fails
      const replayRes = await request(replicaApp)
        .post('/auth/v1/mcp/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          code: exchangeCode,
          code_verifier: codeVerifier,
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback'
        });
      expect(replayRes.statusCode).toEqual(400);
      expect(replayRes.body).toEqual({ error: 'invalid_grant' });
    });

    it('supports public loopback clients with RFC 8252 port relaxation and validates all error paths', async () => {
      const app = await buildApp();

      // Invalid registration metadata & disallowed redirect URI
      expect(
        (await request(app).post('/auth/v1/mcp/register').send({})).statusCode
      ).toEqual(400);
      expect(
        (
          await request(app)
            .post('/auth/v1/mcp/register')
            .send({ redirect_uris: ['http://evil.example.com/cb'] })
        ).body
      ).toEqual({ error: 'invalid_redirect_uri' });

      // Register public client with 2 loopback URIs
      const regRes = await request(app)
        .post('/auth/v1/mcp/register')
        .send({
          redirect_uris: [
            'http://127.0.0.1:40000/callback',
            'http://localhost:40001/callback'
          ]
        });
      expect(regRes.statusCode).toEqual(201);
      const clientId = regRes.body.client_id as string;
      expect(regRes.body.client_secret).toBeUndefined();

      const verifier = generateVerifier();
      const challenge = sha256Base64Url(verifier);

      // Authorize error cases: invalid query, bad client_id, missing redirect_uri with >1 URIs, unregistered redirect_uri
      expect(
        (await request(app).get('/auth/v1/mcp/authorize').query({})).statusCode
      ).toEqual(400);
      expect(
        (
          await request(app).get('/auth/v1/mcp/authorize').query({
            response_type: 'code',
            client_id: 'not-a-valid-client',
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);
      expect(
        (
          await request(app).get('/auth/v1/mcp/authorize').query({
            response_type: 'code',
            client_id: clientId,
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);
      expect(
        (
          await request(app).get('/auth/v1/mcp/authorize').query({
            response_type: 'code',
            client_id: clientId,
            redirect_uri: 'https://evil.example.com/cb',
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);

      // RFC 8252 port relaxation on loopback succeeds
      const authRes = await request(app).get('/auth/v1/mcp/authorize').query({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:59999/callback',
        state: 'mcp-state-123456',
        code_challenge: challenge,
        code_challenge_method: 'S256'
      });
      expect(authRes.statusCode).toEqual(302);

      // Token error cases
      expect(
        (await request(app).post('/auth/v1/mcp/token').send({})).body
      ).toEqual({ error: 'invalid_request' });
      expect(
        (
          await request(app).post('/auth/v1/mcp/token').send({
            grant_type: 'refresh_token',
            client_id: clientId
          })
        ).body
      ).toEqual({ error: 'unsupported_grant_type' });
      expect(
        (
          await request(app).post('/auth/v1/mcp/token').send({
            grant_type: 'authorization_code',
            client_id: clientId
          })
        ).body
      ).toEqual({ error: 'invalid_request' });
      expect(
        (
          await request(app).post('/auth/v1/mcp/token').send({
            grant_type: 'authorization_code',
            client_id: 'bad-client',
            code: 'abc',
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_client' });
      expect(
        (
          await request(app).post('/auth/v1/mcp/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: 'not-a-jwt',
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Code issued for another client, redirect mismatch, wrong verifier, disallowed subject, and JTI pruning
      const decodedClient = await verifyMcpOAuthClient(clientId, fakePublicKey);
      const codeForOther = await signCliExchangeCode(
        {
          subject: 'user1',
          redirectUri: 'http://127.0.0.1:59999/callback',
          codeChallenge: challenge,
          clientJti: 'different-client-jti'
        },
        fakePrivateKey
      );
      expect(
        (
          await request(app).post('/auth/v1/mcp/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: codeForOther,
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Code with clientJti also rejected by /auth/v1/cli/token
      const codeForClient = await signCliExchangeCode(
        {
          subject: 'user1',
          redirectUri: 'http://127.0.0.1:59999/callback',
          codeChallenge: challenge,
          clientJti: decodedClient.jti
        },
        fakePrivateKey
      );
      expect(
        (
          await request(app).post('/auth/v1/cli/token').send({
            grant_type: 'authorization_code',
            code: codeForClient,
            code_verifier: verifier,
            redirect_uri: 'http://127.0.0.1:59999/callback'
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Redirect URI mismatch & wrong verifier
      expect(
        (
          await request(app).post('/auth/v1/mcp/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: codeForClient,
            code_verifier: verifier,
            redirect_uri: 'http://127.0.0.1:11111/callback'
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });
      expect(
        (
          await request(app).post('/auth/v1/mcp/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: codeForClient,
            code_verifier: generateVerifier()
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Disallowed subject + tightened origin invalidating previously registered HTTPS client
      const httpsReg = await request(app)
        .post('/auth/v1/mcp/register')
        .send({ redirect_uris: ['https://old-client.example.com/cb'] });
      const httpsClientId = httpsReg.body.client_id as string;

      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI,
        ACCESS_TOKEN_ALLOWED_SUBJECT: 'only-owner',
        CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS: 'https://claude.ai'
      });
      const restrictedApp = await buildApp();
      expect(
        (
          await request(restrictedApp).post('/auth/v1/mcp/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: codeForClient,
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });
      expect(
        (
          await request(restrictedApp).get('/auth/v1/mcp/authorize').query({
            response_type: 'code',
            client_id: httpsClientId,
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);

      // Disallowed redirect_uri in exchange code rejected by verifyCliExchangeCode
      const badCode = await signCliExchangeCode(
        {
          subject: 'user1',
          redirectUri: 'https://evil.example.com/cb',
          codeChallenge: challenge
        },
        fakePrivateKey
      );
      await expect(
        verifyCliExchangeCode(badCode, fakePublicKey)
      ).rejects.toThrow('Disallowed redirect_uri');

      // Consume one code, advance Date.now, and verify pruneConsumedJtis cleans it up
      const success1 = await request(app).post('/auth/v1/mcp/token').send({
        grant_type: 'authorization_code',
        client_id: clientId,
        code: codeForClient,
        code_verifier: verifier
      });
      expect(success1.statusCode).toEqual(200);

      const realNow = Date.now;
      jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 120_000);
      try {
        const code2 = await signCliExchangeCode(
          {
            subject: 'user1',
            redirectUri: 'http://127.0.0.1:59999/callback',
            codeChallenge: challenge,
            clientJti: decodedClient.jti
          },
          fakePrivateKey
        );
        const success2 = await request(app).post('/auth/v1/mcp/token').send({
          grant_type: 'authorization_code',
          client_id: clientId,
          code: code2,
          code_verifier: verifier
        });
        expect(success2.statusCode).toEqual(200);
      } finally {
        jest.restoreAllMocks();
      }
    });

    it('supports unified OAuth 2.1 PKCE flows for Web UI and local CLI static clients', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        OAUTH_GOOGLE_CALLBACK_URI:
          'https://api.example.com/auth/v1/oauth/google/callback',
        MAPBOX_API_TOKEN: 'pk.unified-mapbox-token'
      });

      const app = express();
      app.use(await authRouter());
      app.use(await cliAuthRouter());

      const webUiRedirect = getWebUiRedirectUri(
        fakeAuthEnv.CORS_FRONTEND_ENDPOINT
      );
      const verifier = generateVerifier();
      const challenge = sha256Base64Url(verifier);

      // 1. Web UI authorize rejects foreign redirect_uri
      const badWebUiRedirect = await request(app)
        .get('/auth/v1/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: WEB_UI_OAUTH_CLIENT_ID,
          redirect_uri: 'https://evil.example.com/callback',
          code_challenge: challenge,
          code_challenge_method: 'S256'
        });
      expect(badWebUiRedirect.statusCode).toEqual(400);

      // 2. Web UI authorize without prompt=select_account omits prompt on Google URL
      const silentAuth = await request(app)
        .get('/auth/v1/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: WEB_UI_OAUTH_CLIENT_ID,
          state: CLIENT_STATE,
          code_challenge: challenge,
          code_challenge_method: 'S256'
        });
      expect(silentAuth.statusCode).toEqual(302);
      const silentGoogleUrl = new URL(silentAuth.headers['location']);
      expect(silentGoogleUrl.searchParams.get('prompt')).toBeNull();
      expect(silentGoogleUrl.searchParams.get('redirect_uri')).toEqual(
        'https://api.example.com/auth/v1/oauth/google/callback'
      );

      // 3. Web UI authorize with prompt=select_account forwards it to Google
      const explicitAuth = await request(app)
        .get('/auth/v1/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: WEB_UI_OAUTH_CLIENT_ID,
          redirect_uri: webUiRedirect,
          state: CLIENT_STATE,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          prompt: 'select_account'
        });
      expect(explicitAuth.statusCode).toEqual(302);
      const explicitGoogleUrl = new URL(explicitAuth.headers['location']);
      expect(explicitGoogleUrl.searchParams.get('prompt')).toEqual(
        'select_account'
      );
      const webUiSignedState = explicitGoogleUrl.searchParams.get('state')!;

      // 4. Google callback returns exchange code to Web UI callback URI
      nock('https://oauth2.googleapis.com').post('/token').reply(200, {
        access_token: 'google-access-token',
        expires_in: 3600,
        scope: 'profile',
        token_type: 'Bearer'
      });
      nock('https://www.googleapis.com').get('/oauth2/v2/userinfo').reply(200, {
        id: 'web-user-1',
        picture: 'https://lh4.googleusercontent.com/web-user-1.jpg'
      });

      const webUiCb = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'google-web-code', state: webUiSignedState });
      expect(webUiCb.statusCode).toEqual(302);
      const webUiCbUrl = new URL(webUiCb.headers['location']);
      expect(webUiCbUrl.origin + webUiCbUrl.pathname).toEqual(webUiRedirect);
      expect(webUiCbUrl.searchParams.get('state')).toEqual(CLIENT_STATE);
      const webUiExchangeCode = webUiCbUrl.searchParams.get('code')!;

      // Cannot redeem a Web UI code using photos-drive-cli client_id
      const crossClientRes = await request(app)
        .post('/auth/v1/oauth/token')
        .send({
          grant_type: 'authorization_code',
          client_id: CLI_OAUTH_CLIENT_ID,
          code: webUiExchangeCode,
          code_verifier: verifier,
          redirect_uri: webUiRedirect
        });
      expect(crossClientRes.statusCode).toEqual(400);
      expect(crossClientRes.body).toEqual({ error: 'invalid_grant' });

      // 5. Redeem Web UI code with CORS from frontend origin -> Web UI JWT + /api/v1/auth/me
      const webUiTokenRes = await request(app)
        .post('/auth/v1/oauth/token')
        .set('Origin', fakeAuthEnv.CORS_FRONTEND_ENDPOINT)
        .send({
          grant_type: 'authorization_code',
          client_id: WEB_UI_OAUTH_CLIENT_ID,
          code: webUiExchangeCode,
          code_verifier: verifier,
          redirect_uri: webUiRedirect
        });
      expect(webUiTokenRes.statusCode).toEqual(200);
      expect(webUiTokenRes.headers['access-control-allow-origin']).toEqual(
        fakeAuthEnv.CORS_FRONTEND_ENDPOINT
      );

      const publicKey = await importSPKI(fakePublicKey, 'EdDSA');
      const verifiedWebUiJwt = await jwtVerify(
        webUiTokenRes.body.access_token,
        publicKey,
        {
          issuer: ACCESS_TOKEN_ISSUER,
          audience: WEB_UI_ACCESS_TOKEN_AUDIENCE
        }
      );
      expect(verifiedWebUiJwt.payload.sub).toEqual('web-user-1');
      expect(verifiedWebUiJwt.payload.picture).toEqual(
        'https://lh4.googleusercontent.com/web-user-1.jpg'
      );

      const meRes = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${webUiTokenRes.body.access_token}`);
      expect(meRes.statusCode).toEqual(200);
      expect(meRes.body).toEqual({
        userId: 'web-user-1',
        userProfileUrl: 'https://lh4.googleusercontent.com/web-user-1.jpg',
        mapboxApiToken: 'pk.unified-mapbox-token'
      });

      // 6. Local CLI static client (photos-drive-cli) rejects non-loopback & works for loopback
      const badCliAuth = await request(app)
        .get('/auth/v1/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: CLI_OAUTH_CLIENT_ID,
          redirect_uri: 'https://evil.example.com/callback',
          code_challenge: challenge,
          code_challenge_method: 'S256'
        });
      expect(badCliAuth.statusCode).toEqual(400);

      const cliAuth = await request(app).get('/auth/v1/oauth/authorize').query({
        response_type: 'code',
        client_id: CLI_OAUTH_CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: CLIENT_STATE,
        code_challenge: challenge,
        code_challenge_method: 'S256'
      });
      expect(cliAuth.statusCode).toEqual(302);
      const cliSignedState = new URL(
        cliAuth.headers['location']
      ).searchParams.get('state')!;

      nock('https://oauth2.googleapis.com').post('/token').reply(200, {
        access_token: 'google-cli-token',
        expires_in: 3600,
        scope: 'profile',
        token_type: 'Bearer'
      });
      nock('https://www.googleapis.com').get('/oauth2/v2/userinfo').reply(200, {
        id: 'cli-user-1',
        picture: 'https://lh4.googleusercontent.com/cli-user-1.jpg'
      });

      const cliCb = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'google-cli-code', state: cliSignedState });
      expect(cliCb.statusCode).toEqual(302);
      const cliExchangeCode = new URL(
        cliCb.headers['location']
      ).searchParams.get('code')!;

      // Cannot escalate CLI code to Web UI token
      const escalateRes = await request(app).post('/auth/v1/oauth/token').send({
        grant_type: 'authorization_code',
        client_id: WEB_UI_OAUTH_CLIENT_ID,
        code: cliExchangeCode,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI
      });
      expect(escalateRes.statusCode).toEqual(400);

      const cliTokenRes = await request(app).post('/auth/v1/oauth/token').send({
        grant_type: 'authorization_code',
        client_id: CLI_OAUTH_CLIENT_ID,
        code: cliExchangeCode,
        code_verifier: verifier,
        redirect_uri: REDIRECT_URI
      });
      expect(cliTokenRes.statusCode).toEqual(200);

      const verifiedCliJwt = await jwtVerify(
        cliTokenRes.body.access_token,
        publicKey,
        {
          issuer: ACCESS_TOKEN_ISSUER,
          audience: MCP_ACCESS_TOKEN_AUDIENCE
        }
      );
      expect(verifiedCliJwt.payload.sub).toEqual('cli-user-1');
      expect(verifiedCliJwt.payload.picture).toBeUndefined();
    });

    it('returns 501 for /auth/v1/oauth when neither OAUTH_GOOGLE_CALLBACK_URI nor CLI_LOGIN_GOOGLE_CALLBACK_URI is set', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        OAUTH_GOOGLE_CALLBACK_URI: '',
        CLI_LOGIN_GOOGLE_CALLBACK_URI: ''
      });

      const app = await buildApp();
      const res = await request(app).get('/auth/v1/oauth/authorize');
      expect(res.statusCode).toEqual(501);
    });

    it.each([
      'not-a-url',
      'http://claude.ai',
      'https://claude.ai/path',
      'https://claude.ai?foo=bar',
      'https://claude.ai#frag'
    ])(
      'rejects invalid CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS entry %s',
      async (badOrigin) => {
        cleanupTestEnvFn();
        cleanupTestEnvFn = setupTestEnv({
          ...fakeAuthEnv,
          CLI_LOGIN_GOOGLE_CALLBACK_URI: CLI_CALLBACK_URI,
          CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS: badOrigin
        });

        await expect(buildApp()).rejects.toThrow();
      }
    );
  });
});
