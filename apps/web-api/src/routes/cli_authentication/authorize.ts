import { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getAppConfig } from '../../app_config';
import { rateLimitKey } from '../../utils/rateLimitKey';
import { GOOGLE_LOGIN_PAGE_URL } from '../authentication/goto_google_login';
import { createCliRedirectUriSchema, signCliLoginState } from './tokens';

/**
 * Starts a CLI / MCP login: validates the callback redirect + PKCE challenge,
 * signs them into `state`, and redirects the browser to Google Sign-In.
 */
export default async function () {
  const config = getAppConfig();
  const router: Router = Router();
  const authorizeQuerySchema = z.object({
    redirect_uri: createCliRedirectUriSchema(
      config.cliLoginAllowedRedirectUris
    ),
    state: z.string().regex(/^[\w.~-]{16,2048}$/),
    code_challenge: z.string().regex(/^[\w-]{43,128}$/),
    code_challenge_method: z.literal('S256')
  });

  router.get(
    '/auth/v1/cli/authorize',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 50,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');

      const query = authorizeQuerySchema.safeParse(req.query);
      if (!query.success) {
        return res
          .status(400)
          .type('text/plain')
          .send('Invalid sign-in request. Please retry from your AI agent.');
      }

      const state = await signCliLoginState(
        {
          redirectUri: query.data.redirect_uri,
          clientState: query.data.state,
          codeChallenge: query.data.code_challenge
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
        state
      }).toString();

      return res.redirect(url.toString());
    }
  );

  return router;
}
