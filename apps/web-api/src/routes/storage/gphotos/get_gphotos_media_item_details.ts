import { wrap } from 'async-middleware';
import axios from 'axios';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { verifyAuthentication } from '../../../middlewares/authentication';
import { verifyAuthorization } from '../../../middlewares/authorization';
import {
  GPhotosClientsRepository,
  NoGPhotosClientFoundError
} from '../../../services/core/storage/gphotos/GPhotosClientsRepository';
import logger from '../../../utils/logger';
import { rateLimitKey } from '../../../utils/rateLimitKey';

const getGPhotosMediaItemParamsSchema = z.object({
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
      const params = getGPhotosMediaItemParamsSchema.safeParse(req.params);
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
        } else if (axios.isAxiosError(err)) {
          const errorCode = err.response?.status ?? 500;
          const errorMessage = err.response?.data;

          return res.status(errorCode).json({
            error: errorMessage
          });
        } else {
          logger.error({ err }, 'Unexpected error fetching GPhotos media item');
          return res.status(500).json({
            error: 'Internal Server Error'
          });
        }
      }
    })
  );

  return router;
}
