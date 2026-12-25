import { Request, Response, Router } from 'express';
import { getAppConfig } from '../../app_config';
import authorize from './authorize';
import googleCallback from './google_callback';
import token from './token';

/**
 * Stateless PKCE + loopback Google Sign-In routes for the Photos Drive MCP
 * server / CLI. Disabled unless CLI_LOGIN_GOOGLE_CALLBACK_URI is configured.
 */
export default async function () {
  const router: Router = Router();

  if (!getAppConfig().cliLoginGoogleCallbackUri) {
    router.use('/auth/v1/cli', (_req: Request, res: Response) => {
      res
        .status(501)
        .json({ error: 'CLI / MCP login is not enabled on this server' });
    });
    return router;
  }

  router.use(await authorize());
  router.use(await googleCallback());
  router.use(await token());

  return router;
}
