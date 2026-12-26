import { wrap } from 'async-middleware';
import cors from 'cors';
import { json, Request, Response, Router, urlencoded } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getAppConfig } from '../../app_config';
import { rateLimitKey } from '../../utils/rateLimitKey';
import { GOOGLE_LOGIN_PAGE_URL } from '../authentication/goto_google_login';
import {
  CliExchangeCode,
  isAllowedOAuthRedirectUri,
  isSubjectAllowed,
  issueMcpOAuthClient,
  McpOAuthClient,
  redirectUriMatches,
  safeEqual,
  sha256Base64Url,
  signCliLoginState,
  signMcpAccessToken,
  verifyCliExchangeCode,
  verifyMcpClientSecret,
  verifyMcpOAuthClient
} from './tokens';

const registerRequestSchema = z.object({
  client_name: z.string().max(256).optional(),
  redirect_uris: z.array(z.string().min(1)).min(1).max(10),
  token_endpoint_auth_method: z
    .enum(['none', 'client_secret_post'])
    .default('none')
});

const mcpAuthorizeQuerySchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1).max(4096),
  redirect_uri: z.string().min(1).optional(),
  state: z.string().min(1).max(512).optional(),
  code_challenge: z.string().regex(/^[\w-]{43,128}$/),
  code_challenge_method: z.literal('S256')
});

const mcpTokenRequestSchema = z.object({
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

/**
 * Stateless MCP OAuth 2.1 Authorization Server endpoints (RFC 8414 metadata,
 * RFC 7591 stateless Dynamic Client Registration, PKCE authorize & token).
 *
 * Uses the existing Ed25519 keypair and Google callback URI so no database,
 * Redis, or extra secrets are required.
 */
export default async function () {
  const config = getAppConfig();
  const router: Router = Router();
  const issuerOrigin = new URL(config.cliLoginGoogleCallbackUri).origin;
  const allowedOrigins = new Set(config.cliOAuthAllowedRedirectOrigins);
  const consumedJtis = new Map<string, number>();

  const oauthCors = cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      callback(null, allowedOrigins.has(origin));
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
        authorization_endpoint: `${issuerOrigin}/auth/v1/mcp/authorize`,
        token_endpoint: `${issuerOrigin}/auth/v1/mcp/token`,
        registration_endpoint: `${issuerOrigin}/auth/v1/mcp/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        code_challenge_methods_supported: ['S256']
      });
    }
  );

  router.options('/auth/v1/mcp/register', oauthCors);
  router.post(
    '/auth/v1/mcp/register',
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
    '/auth/v1/mcp/authorize',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 50,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    wrap(async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');

      const query = mcpAuthorizeQuerySchema.safeParse(req.query);
      if (!query.success) {
        return res
          .status(400)
          .type('text/plain')
          .send('Invalid OAuth authorization request.');
      }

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

      let redirectUri: string;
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

      const signedState = await signCliLoginState(
        {
          redirectUri,
          clientState: query.data.state,
          codeChallenge: query.data.code_challenge,
          clientIdHash: sha256Base64Url(client.clientId)
        },
        config.accessTokenJwtPrivateKey
      );

      const url = new URL(GOOGLE_LOGIN_PAGE_URL);
      url.search = new URLSearchParams({
        client_id: config.googleLoginClientId,
        redirect_uri: config.cliLoginGoogleCallbackUri,
        response_type: 'code',
        scope: 'profile',
        prompt: 'select_account',
        state: signedState
      }).toString();

      return res.redirect(url.toString());
    })
  );

  router.options('/auth/v1/mcp/token', oauthCors);
  router.post(
    '/auth/v1/mcp/token',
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

      const body = mcpTokenRequestSchema.safeParse(req.body);
      if (!body.success) {
        return res.status(400).json({ error: 'invalid_request' });
      }

      if (body.data.grant_type !== 'authorization_code') {
        return res.status(400).json({ error: 'unsupported_grant_type' });
      }

      if (!body.data.code || !body.data.code_verifier) {
        return res.status(400).json({ error: 'invalid_request' });
      }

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

      let exchangeCode: CliExchangeCode;
      try {
        exchangeCode = await verifyCliExchangeCode(
          body.data.code,
          config.accessTokenJwtPublicKey,
          config.cliOAuthAllowedRedirectOrigins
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
        !exchangeCode.clientIdHash ||
        !safeEqual(exchangeCode.clientIdHash, sha256Base64Url(client.clientId))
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

      const accessToken = await signMcpAccessToken(
        exchangeCode.subject,
        config.accessTokenJwtPrivateKey,
        config.cliAccessTokenTtlSeconds
      );

      return res.status(200).json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: config.cliAccessTokenTtlSeconds
      });
    })
  );

  return router;
}
