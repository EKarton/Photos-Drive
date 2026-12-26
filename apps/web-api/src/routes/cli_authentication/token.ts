import { wrap } from 'async-middleware';
import { json, Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getAppConfig } from '../../app_config';
import { rateLimitKey } from '../../utils/rateLimitKey';
import {
  CliExchangeCode,
  isSubjectAllowed,
  loopbackRedirectUriSchema,
  safeEqual,
  sha256Base64Url,
  signMcpAccessToken,
  verifyCliExchangeCode
} from './tokens';

const tokenRequestSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: z.string().min(1).max(2048),
  code_verifier: z.string().regex(/^[\w.~-]{43,128}$/),
  redirect_uri: loopbackRedirectUriSchema
});

/**
 * Exchanges a 60-second signed exchange code + PKCE verifier for a short-lived
 * MCP access JWT (stateless, no refresh token).
 */
export default async function () {
  const config = getAppConfig();
  const router: Router = Router();
  const consumedJtis = new Map<string, number>();

  const pruneConsumedJtis = (nowMs: number) => {
    for (const [jti, expiresAtMs] of consumedJtis) {
      if (expiresAtMs <= nowMs) {
        consumedJtis.delete(jti);
      }
    }
  };

  router.post(
    '/auth/v1/cli/token',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 50,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    json(),
    wrap(async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');

      const body = tokenRequestSchema.safeParse(req.body);
      if (!body.success) {
        return res.status(400).json({ error: 'invalid_request' });
      }

      let exchangeCode: CliExchangeCode;
      try {
        exchangeCode = await verifyCliExchangeCode(
          body.data.code,
          config.accessTokenJwtPublicKey
        );
      } catch {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      if (exchangeCode.clientIdHash) {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      const nowMs = Date.now();
      pruneConsumedJtis(nowMs);
      if (consumedJtis.has(exchangeCode.jti)) {
        return res.status(400).json({ error: 'invalid_grant' });
      }

      if (exchangeCode.redirectUri !== body.data.redirect_uri) {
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
