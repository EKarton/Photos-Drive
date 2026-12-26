import { randomBytes } from 'crypto';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { importPKCS8, importSPKI, jwtVerify, SignJWT } from 'jose';
import nock from 'nock';
import request from 'supertest';
import { verifyAuthentication } from '../../../src/middlewares/authentication';
import authRouter from '../../../src/routes/authentication';
import {
  CLI_OAUTH_CLIENT_ID,
  getWebUiRedirectUri,
  isAllowedOAuthRedirectUri,
  isValidLoopbackRedirectUri,
  OAUTH_LOGIN_STATE_AUDIENCE,
  redirectUriMatches,
  safeEqual,
  sha256Base64Url,
  signOAuthExchangeCode,
  signOAuthLoginState,
  verifyDynamicOAuthClient,
  verifyOAuthExchangeCode,
  verifyOAuthLoginState,
  WEB_UI_OAUTH_CLIENT_ID
} from '../../../src/routes/authentication/tokens';
import {
  ACCESS_TOKEN_ISSUER,
  MCP_ACCESS_TOKEN_AUDIENCE,
  WEB_UI_ACCESS_TOKEN_AUDIENCE
} from '../../../src/utils/accessTokenClaims';
import { fakeAuthEnv, fakePrivateKey, fakePublicKey } from '../utils/auth';
import { setupTestEnv } from '../utils/env';

const OAUTH_CALLBACK_URI =
  'https://api.example.com/auth/v1/oauth/google/callback';
const LOOPBACK_REDIRECT_URI = 'http://127.0.0.1:54321/callback';
const CLIENT_STATE = 'client-state-1234567890';

const generateVerifier = () => randomBytes(32).toString('base64url');

describe('Unified OAuth 2.1 Authorization Server routes', () => {
  let cleanupTestEnvFn = () => {};

  const buildApp = async () => {
    const app = express();
    app.use(await authRouter());
    app.get(
      '/api/v1/protected',
      rateLimit({ windowMs: 15 * 60 * 1000, max: 100 }),
      await verifyAuthentication(),
      (req, res) => {
        res.status(200).json({ subject: req.decodedAccessToken.id });
      }
    );
    return app;
  };

  const mockGoogleSignIn = (userId: string, picture?: string) => {
    nock('https://oauth2.googleapis.com').post('/token').reply(200, {
      access_token: 'google-access-token',
      expires_in: 3600,
      scope: 'profile',
      token_type: 'Bearer'
    });
    nock('https://www.googleapis.com')
      .get('/oauth2/v2/userinfo')
      .reply(200, picture ? { id: userId, picture } : { id: userId });
  };

  beforeEach(() => {
    nock.cleanAll();
    cleanupTestEnvFn = setupTestEnv({
      ...fakeAuthEnv,
      OAUTH_GOOGLE_CALLBACK_URI: OAUTH_CALLBACK_URI
    });
  });

  afterEach(() => {
    nock.cleanAll();
    cleanupTestEnvFn();
  });

  describe('token & redirect URI helpers', () => {
    it('validates loopback redirect URIs strictly', () => {
      expect(isValidLoopbackRedirectUri(LOOPBACK_REDIRECT_URI)).toBe(true);
      expect(isValidLoopbackRedirectUri('http://127.0.0.1:80/callback')).toBe(
        false
      );
      expect(
        isValidLoopbackRedirectUri('http://127.0.0.1:70000/callback')
      ).toBe(false);
      expect(isValidLoopbackRedirectUri('https://evil.com/callback')).toBe(
        false
      );
    });

    it('validates OAuth redirect URIs and RFC 8252 loopback matching', () => {
      expect(isAllowedOAuthRedirectUri('not-a-url')).toBe(false);
      expect(isAllowedOAuthRedirectUri('https://claude.ai/cb#frag')).toBe(
        false
      );
      expect(isAllowedOAuthRedirectUri('http://127.0.0.1:8080/cb')).toBe(true);
      expect(isAllowedOAuthRedirectUri('http://localhost:8080/cb')).toBe(true);
      expect(isAllowedOAuthRedirectUri('http://evil.com/cb')).toBe(false);
      expect(isAllowedOAuthRedirectUri('ftp://files.example.com/cb')).toBe(
        false
      );
      expect(isAllowedOAuthRedirectUri('https://claude.ai/cb')).toBe(true);
      expect(
        isAllowedOAuthRedirectUri('https://claude.ai/cb', ['https://claude.ai'])
      ).toBe(true);
      expect(
        isAllowedOAuthRedirectUri('https://evil.com/cb', ['https://claude.ai'])
      ).toBe(false);

      expect(
        redirectUriMatches('https://claude.ai/cb', 'https://claude.ai/cb')
      ).toBe(true);
      expect(
        redirectUriMatches('https://claude.ai/cb', 'https://evil.com/cb')
      ).toBe(false);
      expect(redirectUriMatches('not-a-url', 'http://127.0.0.1:8080/cb')).toBe(
        false
      );
      expect(
        redirectUriMatches(
          'http://127.0.0.1:54321/cb',
          'http://127.0.0.1:12345/cb'
        )
      ).toBe(true);
      expect(
        redirectUriMatches(
          'http://127.0.0.1:54321/other',
          'http://127.0.0.1:12345/cb'
        )
      ).toBe(false);
    });

    it('compares strings safely in constant time', () => {
      expect(safeEqual('abc', 'abc')).toBe(true);
      expect(safeEqual('abc', 'abd')).toBe(false);
      expect(safeEqual('abc', 'abcd')).toBe(false);
    });

    it('rejects disallowed redirect_uri inside signed login state and exchange code', async () => {
      const webUiRedirect = getWebUiRedirectUri(
        fakeAuthEnv.CORS_FRONTEND_ENDPOINT
      );
      const secretKey = await importPKCS8(fakePrivateKey, 'EdDSA');
      const forgedState = await new SignJWT({
        rdr: 'https://evil.example.com/steal',
        cch: sha256Base64Url(generateVerifier()),
        cid: WEB_UI_OAUTH_CLIENT_ID
      })
        .setProtectedHeader({ alg: 'EdDSA' })
        .setIssuedAt()
        .setIssuer(ACCESS_TOKEN_ISSUER)
        .setAudience(OAUTH_LOGIN_STATE_AUDIENCE)
        .setExpirationTime('10m')
        .sign(secretKey);

      await expect(
        verifyOAuthLoginState(forgedState, fakePublicKey, webUiRedirect)
      ).rejects.toThrow('Disallowed redirect_uri');

      const badCode = await signOAuthExchangeCode(
        {
          subject: 'user1',
          redirectUri: 'https://evil.example.com/cb',
          codeChallenge: sha256Base64Url(generateVerifier()),
          clientJti: CLI_OAUTH_CLIENT_ID
        },
        fakePrivateKey
      );
      await expect(
        verifyOAuthExchangeCode(badCode, fakePublicKey, webUiRedirect)
      ).rejects.toThrow('Disallowed redirect_uri');
    });
  });

  describe('GET /auth/v1/oauth/google/callback', () => {
    it('rejects missing or tampered state', async () => {
      const app = await buildApp();

      const missingState = await request(app).get(
        '/auth/v1/oauth/google/callback'
      );
      expect(missingState.statusCode).toEqual(400);

      const badState = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'abc', state: 'not-a-jwt' });
      expect(badState.statusCode).toEqual(400);
    });

    it('redirects with error=access_denied when Google denies or subject is forbidden, and server_error when Google fails', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        OAUTH_GOOGLE_CALLBACK_URI: OAUTH_CALLBACK_URI,
        ACCESS_TOKEN_ALLOWED_SUBJECT: 'allowed-user'
      });

      const app = await buildApp();
      const signedState = await signOAuthLoginState(
        {
          redirectUri: LOOPBACK_REDIRECT_URI,
          clientState: CLIENT_STATE,
          codeChallenge: sha256Base64Url(generateVerifier()),
          clientJti: CLI_OAUTH_CLIENT_ID
        },
        fakePrivateKey
      );

      // User cancelled Google consent
      const deniedRes = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ error: 'access_denied', state: signedState });
      expect(deniedRes.statusCode).toEqual(302);
      const deniedUrl = new URL(deniedRes.headers['location']);
      expect(deniedUrl.searchParams.get('error')).toEqual('access_denied');
      expect(deniedUrl.searchParams.get('state')).toEqual(CLIENT_STATE);

      // Google token exchange fails
      nock('https://oauth2.googleapis.com').post('/token').reply(500);
      const errRes = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'bad-google-code', state: signedState });
      expect(errRes.statusCode).toEqual(302);
      expect(
        new URL(errRes.headers['location']).searchParams.get('error')
      ).toEqual('server_error');

      // Disallowed subject
      mockGoogleSignIn('intruder-user');
      const forbiddenRes = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'valid-code', state: signedState });
      expect(forbiddenRes.statusCode).toEqual(302);
      expect(
        new URL(forbiddenRes.headers['location']).searchParams.get('error')
      ).toEqual('access_denied');
    });
  });

  describe('Dynamic MCP OAuth 2.1 clients', () => {
    it('serves RFC 8414 metadata, supports CORS allowlist, and runs end-to-end confidential flow', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        OAUTH_GOOGLE_CALLBACK_URI: OAUTH_CALLBACK_URI,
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

      // 2. Register confidential client
      const regRes = await request(app)
        .post('/auth/v1/oauth/register')
        .send({
          client_name: 'Claude Web',
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
          token_endpoint_auth_method: 'client_secret_post'
        });
      expect(regRes.statusCode).toEqual(201);
      const clientId = regRes.body.client_id as string;
      const clientSecret = regRes.body.client_secret as string;
      const codeVerifier = generateVerifier();
      const codeChallenge = sha256Base64Url(codeVerifier);

      // 3. Authorize (omitting redirect_uri defaults to single registered URI)
      const authRes = await request(app).get('/auth/v1/oauth/authorize').query({
        response_type: 'code',
        client_id: clientId,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256'
      });
      expect(authRes.statusCode).toEqual(302);
      const signedState = new URL(authRes.headers['location']).searchParams.get(
        'state'
      )!;

      // 4. Google callback on a fresh Express replica (100% stateless)
      mockGoogleSignIn('user1');
      const replicaApp = await buildApp();
      const cbRes = await request(replicaApp)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'google-code', state: signedState });
      expect(cbRes.statusCode).toEqual(302);
      const clientRedirect = new URL(cbRes.headers['location']);
      expect(clientRedirect.origin + clientRedirect.pathname).toEqual(
        'https://claude.ai/api/mcp/auth_callback'
      );
      expect(clientRedirect.searchParams.get('state')).toBeNull();
      const exchangeCode = clientRedirect.searchParams.get('code')!;

      // Wrong client_secret rejected
      const badSecretRes = await request(replicaApp)
        .post('/auth/v1/oauth/token')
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

      // 5. Valid form-urlencoded token exchange succeeds
      const tokenRes = await request(replicaApp)
        .post('/auth/v1/oauth/token')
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
        .post('/auth/v1/oauth/token')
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

    it('covers registration, authorization, and token validation errors + loopback port matching', async () => {
      const app = await buildApp();
      const verifier = generateVerifier();
      const challenge = sha256Base64Url(verifier);

      // Register validation errors
      expect(
        (await request(app).post('/auth/v1/oauth/register').send({})).body
      ).toEqual({ error: 'invalid_client_metadata' });
      expect(
        (
          await request(app)
            .post('/auth/v1/oauth/register')
            .send({ redirect_uris: ['http://evil.example.com/cb'] })
        ).body
      ).toEqual({ error: 'invalid_redirect_uri' });

      // Register public client with two URIs (loopback + https)
      const regRes = await request(app)
        .post('/auth/v1/oauth/register')
        .send({
          redirect_uris: [
            'http://127.0.0.1:12345/callback',
            'https://client.example.com/cb'
          ]
        });
      expect(regRes.statusCode).toEqual(201);
      expect(regRes.body.client_secret).toBeUndefined();
      const clientId = regRes.body.client_id as string;

      // Authorize validation errors
      expect(
        (await request(app).get('/auth/v1/oauth/authorize').query({}))
          .statusCode
      ).toEqual(400);
      expect(
        (
          await request(app).get('/auth/v1/oauth/authorize').query({
            response_type: 'code',
            client_id: 'not-a-valid-jwt',
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);
      // Missing redirect_uri when multiple URIs registered
      expect(
        (
          await request(app).get('/auth/v1/oauth/authorize').query({
            response_type: 'code',
            client_id: clientId,
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);
      // Unregistered redirect_uri
      expect(
        (
          await request(app).get('/auth/v1/oauth/authorize').query({
            response_type: 'code',
            client_id: clientId,
            redirect_uri: 'https://other.example.com/cb',
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);

      // RFC 8252 ephemeral loopback port relaxation succeeds
      const authRes = await request(app).get('/auth/v1/oauth/authorize').query({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: 'http://127.0.0.1:59999/callback',
        state: CLIENT_STATE,
        code_challenge: challenge,
        code_challenge_method: 'S256'
      });
      expect(authRes.statusCode).toEqual(302);

      // Token validation errors
      expect(
        (await request(app).post('/auth/v1/oauth/token').send({})).body
      ).toEqual({ error: 'invalid_request' });
      expect(
        (
          await request(app).post('/auth/v1/oauth/token').send({
            grant_type: 'refresh_token',
            client_id: clientId
          })
        ).body
      ).toEqual({ error: 'unsupported_grant_type' });
      expect(
        (
          await request(app).post('/auth/v1/oauth/token').send({
            grant_type: 'authorization_code',
            client_id: clientId
          })
        ).body
      ).toEqual({ error: 'invalid_request' });
      expect(
        (
          await request(app).post('/auth/v1/oauth/token').send({
            grant_type: 'authorization_code',
            client_id: 'bad-client',
            code: 'some-code',
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_client' });
      expect(
        (
          await request(app).post('/auth/v1/oauth/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: 'bad-code',
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Code issued for another client, redirect mismatch, wrong verifier, disallowed subject, and JTI pruning
      const decodedClient = await verifyDynamicOAuthClient(
        clientId,
        fakePublicKey
      );
      const codeForOther = await signOAuthExchangeCode(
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
          await request(app).post('/auth/v1/oauth/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: codeForOther,
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      const codeForClient = await signOAuthExchangeCode(
        {
          subject: 'user1',
          redirectUri: 'http://127.0.0.1:59999/callback',
          codeChallenge: challenge,
          clientJti: decodedClient.jti
        },
        fakePrivateKey
      );

      // Redirect URI mismatch & wrong verifier
      expect(
        (
          await request(app).post('/auth/v1/oauth/token').send({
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
          await request(app).post('/auth/v1/oauth/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: codeForClient,
            code_verifier: generateVerifier()
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });

      // Disallowed subject + tightened origin invalidating previously registered HTTPS client
      const httpsReg = await request(app)
        .post('/auth/v1/oauth/register')
        .send({ redirect_uris: ['https://old-client.example.com/cb'] });
      const httpsClientId = httpsReg.body.client_id as string;

      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        OAUTH_GOOGLE_CALLBACK_URI: OAUTH_CALLBACK_URI,
        ACCESS_TOKEN_ALLOWED_SUBJECT: 'only-owner',
        CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS:
          'https://claude.ai,https://client.example.com'
      });
      const restrictedApp = await buildApp();
      expect(
        (
          await request(restrictedApp).post('/auth/v1/oauth/token').send({
            grant_type: 'authorization_code',
            client_id: clientId,
            code: codeForClient,
            code_verifier: verifier
          })
        ).body
      ).toEqual({ error: 'invalid_grant' });
      expect(
        (
          await request(restrictedApp).get('/auth/v1/oauth/authorize').query({
            response_type: 'code',
            client_id: httpsClientId,
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);

      // Consume one code, advance Date.now, and verify pruneConsumedJtis cleans it up
      const success1 = await request(app).post('/auth/v1/oauth/token').send({
        grant_type: 'authorization_code',
        client_id: clientId,
        code: codeForClient,
        code_verifier: verifier
      });
      expect(success1.statusCode).toEqual(200);

      const realNow = Date.now;
      jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 120_000);
      try {
        const code2 = await signOAuthExchangeCode(
          {
            subject: 'user1',
            redirectUri: 'http://127.0.0.1:59999/callback',
            codeChallenge: challenge,
            clientJti: decodedClient.jti
          },
          fakePrivateKey
        );
        const success2 = await request(app).post('/auth/v1/oauth/token').send({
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
  });

  describe('Static Web UI and local CLI clients', () => {
    it('supports unified OAuth 2.1 PKCE flows for Web UI and local CLI static clients', async () => {
      cleanupTestEnvFn();
      cleanupTestEnvFn = setupTestEnv({
        ...fakeAuthEnv,
        OAUTH_GOOGLE_CALLBACK_URI: OAUTH_CALLBACK_URI,
        MAPBOX_API_TOKEN: 'pk.unified-mapbox-token'
      });

      const app = await buildApp();
      const webUiRedirect = getWebUiRedirectUri(
        fakeAuthEnv.CORS_FRONTEND_ENDPOINT
      );
      const verifier = generateVerifier();
      const challenge = sha256Base64Url(verifier);

      // 1. Web UI authorize rejects foreign redirect_uri
      expect(
        (
          await request(app).get('/auth/v1/oauth/authorize').query({
            response_type: 'code',
            client_id: WEB_UI_OAUTH_CLIENT_ID,
            redirect_uri: 'https://evil.example.com/callback',
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);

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
        OAUTH_CALLBACK_URI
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
      mockGoogleSignIn(
        'web-user-1',
        'https://lh4.googleusercontent.com/web-user-1.jpg'
      );

      const webUiCb = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'google-web-code', state: webUiSignedState });
      expect(webUiCb.statusCode).toEqual(302);
      const webUiCbUrl = new URL(webUiCb.headers['location']);
      expect(webUiCbUrl.origin + webUiCbUrl.pathname).toEqual(webUiRedirect);
      expect(webUiCbUrl.searchParams.get('state')).toEqual(CLIENT_STATE);
      const webUiExchangeCode = webUiCbUrl.searchParams.get('code')!;

      // Cannot redeem Web UI code using photos-drive-cli client_id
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
      expect(
        (
          await request(app).get('/auth/v1/oauth/authorize').query({
            response_type: 'code',
            client_id: CLI_OAUTH_CLIENT_ID,
            redirect_uri: 'https://evil.example.com/callback',
            code_challenge: challenge,
            code_challenge_method: 'S256'
          })
        ).statusCode
      ).toEqual(400);

      const cliAuth = await request(app).get('/auth/v1/oauth/authorize').query({
        response_type: 'code',
        client_id: CLI_OAUTH_CLIENT_ID,
        redirect_uri: LOOPBACK_REDIRECT_URI,
        state: CLIENT_STATE,
        code_challenge: challenge,
        code_challenge_method: 'S256'
      });
      expect(cliAuth.statusCode).toEqual(302);
      const cliSignedState = new URL(
        cliAuth.headers['location']
      ).searchParams.get('state')!;

      mockGoogleSignIn(
        'cli-user-1',
        'https://lh4.googleusercontent.com/cli-user-1.jpg'
      );

      const cliCb = await request(app)
        .get('/auth/v1/oauth/google/callback')
        .query({ code: 'google-cli-code', state: cliSignedState });
      expect(cliCb.statusCode).toEqual(302);
      const cliExchangeCode = new URL(
        cliCb.headers['location']
      ).searchParams.get('code')!;

      // Cannot escalate CLI code to Web UI token
      expect(
        (
          await request(app).post('/auth/v1/oauth/token').send({
            grant_type: 'authorization_code',
            client_id: WEB_UI_OAUTH_CLIENT_ID,
            code: cliExchangeCode,
            code_verifier: verifier,
            redirect_uri: LOOPBACK_REDIRECT_URI
          })
        ).statusCode
      ).toEqual(400);

      const cliTokenRes = await request(app).post('/auth/v1/oauth/token').send({
        grant_type: 'authorization_code',
        client_id: CLI_OAUTH_CLIENT_ID,
        code: cliExchangeCode,
        code_verifier: verifier,
        redirect_uri: LOOPBACK_REDIRECT_URI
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
          OAUTH_GOOGLE_CALLBACK_URI: OAUTH_CALLBACK_URI,
          CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS: badOrigin
        });

        await expect(buildApp()).rejects.toThrow();
      }
    );
  });
});
