import { Router } from 'express';
import getMe from './get_me';
import googleCallback from './google_callback';
import oauth from './oauth';

/**
 * Unified stateless OAuth 2.1 Authorization Server and session routes serving
 * Web UI, local stdio MCP / CLI, and hosted MCP clients.
 */
export default async function () {
  const router: Router = Router();

  router.use(await oauth());
  router.use(await googleCallback());
  router.use(await getMe());

  return router;
}
