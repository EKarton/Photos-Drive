import { Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { getAppConfig } from '../../app_config';
import { verifyAuthentication } from '../../middlewares/authentication';
import { verifyAuthorization } from '../../middlewares/authorization';
import { WEB_UI_ACCESS_TOKEN_AUDIENCE } from '../../utils/accessTokenClaims';
import { rateLimitKey } from '../../utils/rateLimitKey';

/**
 * Returns session metadata for the authenticated user. The Mapbox API token is
 * only included for Web UI tokens (`aud: Photos-Drive-WebUI`) so MCP clients
 * never receive frontend API keys.
 */
export default async function () {
  const config = getAppConfig();
  const router: Router = Router();

  router.get(
    '/api/v1/auth/me',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 100,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: rateLimitKey
    }),
    await verifyAuthentication(),
    await verifyAuthorization(),
    (req: Request, res: Response) => {
      const isWebUi =
        req.decodedAccessToken.audience === WEB_UI_ACCESS_TOKEN_AUDIENCE;

      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        userId: req.decodedAccessToken.id,
        userProfileUrl: req.decodedAccessToken.picture ?? '',
        ...(isWebUi ? { mapboxApiToken: config.mapboxApiToken } : {})
      });
    }
  );

  return router;
}
