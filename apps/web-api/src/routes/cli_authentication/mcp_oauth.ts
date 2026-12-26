import { wrap } from 'async-middleware';
import cors from 'cors';
import { json, Request, Response, Router, urlencoded } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getAppConfig } from '../../app_config';
import { rateLimitKey } from '../../utils/rateLimitKey';
import { GOOGLE_LOGIN_PAGE_URL } from '../authentication/goto_google_login';
import {
  CLI_OAUTH_CLIENT_ID,
  CliExchangeCode,
  getWebUiRedirectUri,
  isAllowedOAuthRedirectUri,
  isSubjectAllowed,
  issueMcpOAuthClient,
  isValidLoopbackRedirectUri,
  McpOAuthClient,
  redirectUriMatches,
  safeEqual,
  sha256Base64Url,
  signCliLoginState,
  signMcpAccessToken,
  signWebUiAccessToken,
  verifyCliExchangeCode,
  verifyMcpClientSecret,
  verifyMcpOAuthClient,
  WEB_UI_OAUTH_CLIENT_ID
} from './tokens';

const registerRequestSchema = z.object({
  client_name: z.string().max(256).optional(),
  redirect_uris: z.array(z.string().min(1)).min(1).max(10),
  token_endpoint_auth_method: z
    .enum(['none', 'client_secret_post'])
    .default('none')
});

const oauthAuthorizeQuerySchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1).max(4096),
  redirect_uri: z.string().min(1).optional(),
  state: z.string().min(1).max(512).optional(),
  code_challenge: z.string().regex(/^[\w-]{43,128}$/),
  code_challenge_method: z.literal('S256'),
  prompt: z.enum(['select_account']).optional()
});

const oauthTokenRequestSchema = z.object({
  grant_type: z.string().min(1),
  client_id: z.string().min(1).max(4096),
  client_secret: z.string().min(1).max(1024).optional(),
  code: z.string().min(1).max(2048).optional(),
  code_verifier: z
    .string()
    .regex(/^[\w.~-]{43,128}$/)
    .optional(),
  redirect_uri: z.string().min(1).optional()
});

const REGISTER_PATHS = ['/auth/v1/oauth/register', '/auth/v1/mcp/register'];
const AUTHORIZE_PATHS = ['/auth/v1/oauth/authorize', '/auth/v1/mcp/authorize'];
const TOKEN_PATHS = ['/auth/v1/oauth/token', '/auth/v1/mcp/token'];

/**
 * Unified stateless OAuth 2.1 Authorization Server endpoints (RFC 8414
 * metadata, RFC 7591 stateless Dynamic Client Registration, PKCE authorize &
 * token) serving:
 * - Web UI (`client_id = photos-drive-web-ui`, mints `Photos-Drive-WebUI` JWTs)
 * - Local stdio MCP / CLI (`client_id = photos-drive-cli`, loopback-only)
 * - Hosted MCP clients (dynamic EdDSA-signed `client_id`, mints `Photos-Drive-Mcp` JWTs)
 *
 * Uses the existing Ed25519 keypair and a single Google callback URI so no
 * database, Redis, or extra secrets are required.
 */
export default async function () {
  const config = getAppConfig();
  const router: Router = Router();
  const issuerOrigin = new URL(config.oauthGoogleCallbackUri).origin;
  const webUiOrigin = new URL(config.corsFrontendEndpoint).origin;
  const webUiRedirectUri = getWebUiRedirectUri(config.corsFrontendEndpoint);
  const allowedCorsOrigins = new Set([
    webUiOrigin,
    ...config.cliOAuthAllowedRedirectOrigins
  ]);
  const consumedJtis = new Map<string, number>();

  const oauthCors = cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      callback(null, allowedCorsOrigins.has(origin));
    },
    optionsSuccessStatus: 200
  });

  const pruneConsumedJtis = (nowMs: number) => {
    for (const [jti, expiresAtMs] of consumedJtis) {
      if (expiresAtMs <= nowMs) {
        consumedJtis.delete(jti);
      }
    }
  };

  router.get(
    '/.well-known/oauth-authorization-server',
    oauthCors,
    (_req: Request, res: Response) => {
      res.status(200).json({
        issuer: issuerOrigin,
        authorization_endpoint: `${issuerOrigin}/auth/v1/oauth/authorize`,
        token_endpoint: `${issuerOrigin}/auth/v1/oauth/token`,
        registration_endpoint: `${issuerOrigin}/auth/v1/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        code_challenge_methods_supported: ['S256']
      });
    }
  );

  router.options(REGISTER_PATHS, oauthCors);
  router.post(
    REGISTER_PATHS,
    oauthCors,
    rateLimit({
      windowMs: 60 * 60 * 1000,
      max: 20,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    json(),
    wrap(async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');

      const parsed = registerRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'invalid_client_metadata' });
      }

      for (const uri of parsed.data.redirect_uris) {
        if (
          !isAllowedOAuthRedirectUri(uri, config.cliOAuthAllowedRedirectOrigins)
        ) {
          return res.status(400).json({ error: 'invalid_redirect_uri' });
        }
      }

      const issued = await issueMcpOAuthClient(
        {
          redirectUris: parsed.data.redirect_uris,
          tokenEndpointAuthMethod: parsed.data.token_endpoint_auth_method
        },
        config.accessTokenJwtPrivateKey
      );

      return res.status(201).json({
        client_id: issued.clientId,
        client_id_issued_at: issued.issuedAt,
        ...(issued.clientSecret
          ? {
              client_secret: issued.clientSecret,
              client_secret_expires_at: issued.expiresAt
            }
          : {}),
        client_name: parsed.data.client_name,
        redirect_uris: parsed.data.redirect_uris,
        token_endpoint_auth_method: parsed.data.token_endpoint_auth_method,
        grant_types: ['authorization_code'],
        response_types: ['code']
      });
    })
  );

  router.get(
    AUTHORIZE_PATHS,
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 50,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    wrap(async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');

      const query = oauthAuthorizeQuerySchema.safeParse(req.query);
      if (!query.success) {
        return res
          .status(400)
          .type('text/plain')
          .send('Invalid OAuth authorization request.');
      }

      let clientJti: string;
      let redirectUri: string;
      let selectAccount = true;

      if (query.data.client_id === WEB_UI_OAUTH_CLIENT_ID) {
        if (
          query.data.redirect_uri &&
          query.data.redirect_uri !== webUiRedirectUri
        ) {
          return res
            .status(400)
            .type('text/plain')
            .send('Unregistered redirect_uri.');
        }
        clientJti = WEB_UI_OAUTH_CLIENT_ID;
        redirectUri = webUiRedirectUri;
        selectAccount = query.data.prompt === 'select_account';
      } else if (query.data.client_id === CLI_OAUTH_CLIENT_ID) {
        if (
          !query.data.redirect_uri ||
          !isValidLoopbackRedirectUri(query.data.redirect_uri)
        ) {
          return res
            .status(400)
            .type('text/plain')
            .send('Unregistered redirect_uri.');
        }
        clientJti = CLI_OAUTH_CLIENT_ID;
        redirectUri = query.data.redirect_uri;
      } else {
        let client: McpOAuthClient;
        try {
          client = await verifyMcpOAuthClient(
            query.data.client_id,
            config.accessTokenJwtPublicKey,
            config.cliOAuthAllowedRedirectOrigins
          );
        } catch {
          return res.status(400).type('text/plain').send('Invalid client_id.');
        }

        if (query.data.redirect_uri) {
          if (
            !client.redirectUris.some((registered) =>
              redirectUriMatches(query.data.redirect_uri!, registered)
            )
          ) {
            return res
              .status(400)
              .type('text/plain')
              .send('Unregistered redirect_uri.');
          }
          redirectUri = query.data.redirect_uri;
        } else if (client.redirectUris.length === 1) {
          redirectUri = client.redirectUris[0];
        } else {
          return res
            .status(400)
            .type('text/plain')
            .send('redirect_uri is required for clients with multiple URIs.');
        }
        clientJti = client.jti;
      }

      const signedState = await signCliLoginState(
        {
          redirectUri,
          clientState: query.data.state,
          codeChallenge: query.data.code_challenge,
          clientJti
        },
        config.accessTokenJwtPrivateKey
      );

      const url = new URL(GOOGLE_LOGIN_PAGE_URL);
      const googleParams = new URLSearchParams({
        client_id: config.googleLoginClientId,
        redirect_uri: config.oauthGoogleCallbackUri,
        response_type: 'code',
        scope: 'profile',
        state: signedState
      });
      if (selectAccount) {
        googleParams.set('prompt', 'select_account');
      }
      url.search = googleParams.toString();

      return res.redirect(url.toString());
    })
  );

  router.options(TOKEN_PATHS, oauthCors);
  router.post(
    TOKEN_PATHS,
    oauthCors,
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 50,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    urlencoded({ extended: false }),
    json(),
    wrap(async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');

      const body = oauthTokenRequestSchema.safeParse(req.body);
      if (!body.success) {
        return res.status(400).json({ error: 'invalid_request' });
      }

      if (body.data.grant_type !== 'authorization_code') {
        return res.status(400).json({ error: 'unsupported_grant_type' });
      }

      if (!body.data.code || !body.data.code_verifier) {
        return res.status(400).json({ error: 'invalid_request' });
      }

      let expectedClientJti: string;
      const isWebUiClient = body.data.client_id === WEB_UI_OAUTH_CLIENT_ID;

      if (isWebUiClient) {
        expectedClientJti = WEB_UI_OAUTH_CLIENT_ID;
      } else if (body.data.client_id === CLI_OAUTH_CLIENT_ID) {
        expectedClientJti = CLI_OAUTH_CLIENT_ID;
      } else {
        let client: McpOAuthClient;
        try {
          client = await verifyMcpOAuthClient(
            body.data.client_id,
            config.accessTokenJwtPublicKey,
            config.cliOAuthAllowedRedirectOrigins
          );
        } catch {
          return res.status(400).json({ error: 'invalid_client' });
        }

        if (client.tokenEndpointAuthMethod === 'client_secret_post') {
          if (
            !body.data.client_secret ||
            !client.secretSalt ||
            !client.secretHash ||
            !verifyMcpClientSecret(
              body.data.client_secret,
              client.secretSalt,
              client.secretHash
            )
          ) {
            return res.status(400).json({ error: 'invalid_client' });
          }
        }
        expectedClientJti = client.jti;
      }

      let exchangeCode: CliExchangeCode;
      try {
        exchangeCode = await verifyCliExchangeCode(
          body.data.code,
          config.accessTokenJwtPublicKey,
          config.cliOAuthAllowedRedirectOrigins,
          webUiRedirectUri
        );
      } catch {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      const nowMs = Date.now();
      pruneConsumedJtis(nowMs);
      if (consumedJtis.has(exchangeCode.jti)) {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      if (
        !exchangeCode.clientJti ||
        !safeEqual(exchangeCode.clientJti, expectedClientJti)
      ) {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      if (
        body.data.redirect_uri &&
        exchangeCode.redirectUri !== body.data.redirect_uri
      ) {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      if (
        !safeEqual(
          sha256Base64Url(body.data.code_verifier),
          exchangeCode.codeChallenge
        )
      ) {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      if (
        !isSubjectAllowed(
          exchangeCode.subject,
          config.accessTokenAllowedSubject
        )
      ) {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      consumedJtis.set(exchangeCode.jti, exchangeCode.expiresAtMs);

      const ttlSeconds = isWebUiClient
        ? config.webUiAccessTokenTtlSeconds
        : config.cliAccessTokenTtlSeconds;
      const accessToken = isWebUiClient
        ? await signWebUiAccessToken(
            exchangeCode.subject,
            config.accessTokenJwtPrivateKey,
            ttlSeconds,
            exchangeCode.picture
          )
        : await signMcpAccessToken(
            exchangeCode.subject,
            config.accessTokenJwtPrivateKey,
            ttlSeconds
          );

      return res.status(200).json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ttlSeconds
      });
    })
  );

  return router;
}
