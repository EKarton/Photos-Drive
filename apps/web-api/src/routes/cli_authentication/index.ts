import { Request, Response, Router } from 'express';
import { getAppConfig } from '../../app_config';
import authorize from './authorize';
import googleCallback from './google_callback';
import mcpOAuth from './mcp_oauth';
import token from './token';

/**
 * Stateless PKCE Google Sign-In routes for Web UI, local CLI / stdio MCP, and
 * hosted MCP OAuth 2.1 clients. Disabled unless OAUTH_GOOGLE_CALLBACK_URI (or
 * legacy CLI_LOGIN_GOOGLE_CALLBACK_URI) is set.
 */
export default async function () {
  const router: Router = Router();

  if (!getAppConfig().oauthGoogleCallbackUri) {
    const disabled = (_req: Request, res: Response) => {
      res.status(501).json({
        error: 'OAuth / CLI / MCP login is not enabled on this server'
      });
    };
    router.use('/auth/v1/oauth', disabled);
    router.use('/auth/v1/cli', disabled);
    router.use('/auth/v1/mcp', disabled);
    return router;
  }

  router.use(await authorize());
  router.use(await googleCallback());
  router.use(await token());
  router.use(await mcpOAuth());

  return router;
}
