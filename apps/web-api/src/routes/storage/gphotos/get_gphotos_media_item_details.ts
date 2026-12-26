import { wrap } from 'async-middleware';
import axios from 'axios';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { verifyAuthentication } from '../../../middlewares/authentication';
import { verifyAuthorization } from '../../../middlewares/authorization';
import {
  GPhotosClientsRepository,
  NoGPhotosClientFoundError
} from '../../../services/core/storage/gphotos/GPhotosClientsRepository';
import {
  ReauthRequiredError,
  TokenRefreshTimeoutError
} from '../../../services/core/storage/gphotos/TokenRefreshCoordinator';
import logger from '../../../utils/logger';
import { rateLimitKey } from '../../../utils/rateLimitKey';

const GPhotosMediaItemParamsSchema = z.object({
  gMediaItemId: z.string().regex(/^[\w-]+:[\w-]+$/)
});

export default async function (gPhotoClientRepo: GPhotosClientsRepository) {
  const router: Router = Router();

  router.get(
    '/api/v1/storage/gphotos/media-items/:gMediaItemId',
    await verifyAuthentication(),
    await verifyAuthorization(),
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 1200,
      keyGenerator: rateLimitKey
    }),
    wrap(async (req, res) => {
      const params = GPhotosMediaItemParamsSchema.safeParse(req.params);
      if (!params.success) {
        return res.status(400).json({ error: 'Invalid media item ID format' });
      }

      const rawGMediaItemIdParts = params.data.gMediaItemId.split(':');
      const gPhotosClientId = rawGMediaItemIdParts[0];
      const gPhotosMediaItemId = rawGMediaItemIdParts[1];

      try {
        const client = gPhotoClientRepo.getGPhotosClientById(gPhotosClientId);
        const mediaItem = await client.getMediaItem(gPhotosMediaItemId);

        return res.status(200).json({
          baseUrl: mediaItem.baseUrl,
          mimeType: mediaItem.mimeType,
          mediaMetadata: mediaItem.mediaMetadata
        });
      } catch (err) {
        if (err instanceof NoGPhotosClientFoundError) {
          return res.status(404).json({
            error: 'No GPhotos client found'
          });
        } else if (
          err instanceof ReauthRequiredError ||
          err instanceof TokenRefreshTimeoutError
        ) {
          logger.error(
            { err },
            'Google Photos storage credentials unavailable'
          );
          return res.status(503).json({
            error: 'Google Photos storage credentials unavailable'
          });
        } else if (axios.isAxiosError(err)) {
          const upstreamStatus = err.response?.status;
          if (upstreamStatus === 401 || upstreamStatus === 403) {
            logger.error(
              { err },
              'Upstream Google Photos authentication failed'
            );
            return res.status(502).json({
              error: 'Upstream Google Photos authentication failed'
            });
          }

          const errorCode = upstreamStatus ?? 500;
          const errorMessage = err.response?.data;

          return res.status(errorCode).json({
            error: errorMessage
          });
        } else {
          logger.error({ err }, 'Unexpected error fetching GPhotos media item');
          return res.status(500).json({
            error: (err as Error)?.message
          });
        }
      }
    })
  );

  return router;
}
