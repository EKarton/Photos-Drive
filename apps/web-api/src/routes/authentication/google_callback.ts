import axios from 'axios';
import { Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { getAppConfig } from '../../app_config';
import logger from '../../utils/logger';
import { rateLimitKey } from '../../utils/rateLimitKey';
import {
  getWebUiRedirectUri,
  isSubjectAllowed,
  OAuthLoginState,
  signOAuthExchangeCode,
  verifyOAuthLoginState,
  WEB_UI_OAUTH_CLIENT_ID
} from './tokens';

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const GOOGLE_USER_INFO_URL =
  'https://www.googleapis.com/oauth2/v2/userinfo';

const callbackQuerySchema = z.object({
  state: z.string().min(1),
  code: z.string().min(1).optional(),
  error: z.string().optional()
});

/**
 * Handles the single Google OAuth2 callback for all clients (Web UI, local
 * stdio MCP / CLI, and hosted MCP): verifies the signed state, exchanges
 * Google's code, checks the allow-list, mints a 60s PKCE-bound exchange code,
 * and redirects back to the client's validated redirect_uri.
 */
export default async function () {
  const config = getAppConfig();
  const router: Router = Router();
  const webUiRedirectUri = getWebUiRedirectUri(config.corsFrontendEndpoint);

  router.get(
    '/auth/v1/oauth/google/callback',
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

      let loginState: OAuthLoginState;
      try {
        if (!query.success) {
          throw new Error('Invalid query');
        }
        loginState = await verifyOAuthLoginState(
          query.data.state,
          config.accessTokenJwtPublicKey,
          webUiRedirectUri,
          config.cliOAuthAllowedRedirectOrigins
        );
      } catch (error) {
        logger.debug(`Invalid OAuth login state: ${error}`);
        return res
          .status(400)
          .type('text/plain')
          .send(
            'This sign-in link is invalid or has expired. Please retry signing in.'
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
      let picture: string | undefined;
      try {
        const tokenResponse = await axios.post(GOOGLE_TOKEN_URL, {
          code,
          client_id: config.googleLoginClientId,
          client_secret: config.googleLoginClientSecret,
          redirect_uri: config.oauthGoogleCallbackUri,
          grant_type: 'authorization_code'
        });
        const userInfo = await axios.get(GOOGLE_USER_INFO_URL, {
          headers: {
            Authorization: `Bearer ${tokenResponse.data.access_token}`
          }
        });
        subject = z.string().min(1).parse(userInfo.data.id);
        if (
          typeof userInfo.data.picture === 'string' &&
          userInfo.data.picture.length > 0
        ) {
          picture = userInfo.data.picture;
        }
      } catch (err) {
        logger.error(`Error authenticating OAuth login with Google: ${err}`);
        return redirectToClient({ error: 'server_error' });
      }

      if (!isSubjectAllowed(subject, config.accessTokenAllowedSubject)) {
        logger.debug(`User ${subject} is forbidden`);
        return redirectToClient({ error: 'access_denied' });
      }

      const exchangeCode = await signOAuthExchangeCode(
        {
          subject,
          redirectUri: loginState.redirectUri,
          codeChallenge: loginState.codeChallenge,
          clientJti: loginState.clientJti,
          picture:
            loginState.clientJti === WEB_UI_OAUTH_CLIENT_ID
              ? picture
              : undefined
        },
        config.accessTokenJwtPrivateKey
      );

      return redirectToClient({ code: exchangeCode });
    }
  );

  return router;
}
