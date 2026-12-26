import axios from 'axios';
import { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getAppConfig } from '../../app_config';
import logger from '../../utils/logger';
import { rateLimitKey } from '../../utils/rateLimitKey';
import {
  GOOGLE_TOKEN_URL,
  GOOGLE_USER_INFO_URL
} from '../authentication/exchange_google_token';
import {
  CliLoginState,
  isSubjectAllowed,
  signCliExchangeCode,
  verifyCliLoginState
} from './tokens';

const callbackQuerySchema = z.object({
  state: z.string().min(1),
  code: z.string().min(1).optional(),
  error: z.string().optional()
});

/**
 * Handles the redirect back from Google: verifies the signed state, exchanges
 * Google's code, checks the allow-list, mints a 60s PKCE-bound exchange code,
 * and redirects to the local loopback listener.
 */
export default async function () {
  const config = getAppConfig();
  const router: Router = Router();

  router.get(
    '/auth/v1/cli/google/callback',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 50,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');

      const query = callbackQuerySchema.safeParse(req.query);

      let loginState: CliLoginState;
      try {
        if (!query.success) {
          throw new Error('Invalid query');
        }
        loginState = await verifyCliLoginState(
          query.data.state,
          config.accessTokenJwtPublicKey,
          config.cliOAuthAllowedRedirectOrigins
        );
      } catch (error) {
        logger.debug(`Invalid CLI login state: ${error}`);
        return res
          .status(400)
          .type('text/plain')
          .send(
            'This sign-in link is invalid or has expired. Please retry from your AI agent.'
          );
      }

      const redirectToClient = (params: Record<string, string>) => {
        const url = new URL(loginState.redirectUri);
        if (loginState.clientState) {
          url.searchParams.set('state', loginState.clientState);
        }
        for (const [key, value] of Object.entries(params)) {
          url.searchParams.set(key, value);
        }
        return res.redirect(url.toString());
      };

      const { code, error } = query.data;
      if (error || !code) {
        return redirectToClient({ error: 'access_denied' });
      }

      let subject: string;
      try {
        const tokenResponse = await axios.post(GOOGLE_TOKEN_URL, {
          code,
          client_id: config.googleLoginClientId,
          client_secret: config.googleLoginClientSecret,
          redirect_uri: config.cliLoginGoogleCallbackUri,
          grant_type: 'authorization_code'
        });
        const userInfo = await axios.get(GOOGLE_USER_INFO_URL, {
          headers: {
            Authorization: `Bearer ${tokenResponse.data.access_token}`
          }
        });
        subject = z.string().min(1).parse(userInfo.data.id);
      } catch (err) {
        logger.error(`Error authenticating CLI login with Google: ${err}`);
        return redirectToClient({ error: 'server_error' });
      }

      if (!isSubjectAllowed(subject, config.accessTokenAllowedSubject)) {
        logger.debug(`User ${subject} is forbidden`);
        return redirectToClient({ error: 'access_denied' });
      }

      const exchangeCode = await signCliExchangeCode(
        {
          subject,
          redirectUri: loginState.redirectUri,
          codeChallenge: loginState.codeChallenge,
          clientIdHash: loginState.clientIdHash
        },
        config.accessTokenJwtPrivateKey
      );

      return redirectToClient({ code: exchangeCode });
    }
  );

  return router;
}
