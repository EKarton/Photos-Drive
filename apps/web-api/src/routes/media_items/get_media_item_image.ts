import { wrap } from 'async-middleware';
import axios from 'axios';
import { Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { addRequestAbortController } from '../../middlewares/abort-controller';
import { verifyAuthentication } from '../../middlewares/authentication';
import { verifyAuthorization } from '../../middlewares/authorization';
import { MediaItemsStore } from '../../services/core/media_items/BaseMediaItemsStore';
import {
  MediaItem,
  MediaItemId
} from '../../services/core/media_items/MediaItems';
import {
  CloudinaryClientsRepository,
  NoCloudinaryClientFoundError
} from '../../services/core/storage/cloudinary/CloudinaryClientsRepository';
import {
  GPhotosClientsRepository,
  NoGPhotosClientFoundError
} from '../../services/core/storage/gphotos/GPhotosClientsRepository';
import {
  ReauthRequiredError,
  TokenRefreshTimeoutError
} from '../../services/core/storage/gphotos/TokenRefreshCoordinator';
import logger from '../../utils/logger';
import { rateLimitKey } from '../../utils/rateLimitKey';

const getMediaItemImageParamsSchema = z.object({
  id: z.string().includes(':')
});

const getMediaItemImageQuerySchema = z.object({
  width: z.coerce.number().optional(),
  height: z.coerce.number().optional()
});

export default async function (
  mediaItemsRepo: MediaItemsStore,
  gPhotoClientRepo: GPhotosClientsRepository,
  cloudinaryClientRepo: CloudinaryClientsRepository = new CloudinaryClientsRepository()
) {
  const router: Router = Router();

  router.get(
    '/api/v1/media-items/:id/image',
    await verifyAuthentication(),
    await verifyAuthorization(),
    rateLimit({
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 100,
      keyGenerator: rateLimitKey
    }),
    addRequestAbortController(),
    wrap(async (req: Request, res: Response) => {
      const params = getMediaItemImageParamsSchema.safeParse(req.params);
      const query = getMediaItemImageQuerySchema.safeParse(req.query);

      if (!params.success || !query.success) {
        return res.status(400).json({ error: 'Invalid request' });
      }

      const mediaItemId = parseMediaItemId(params.data.id);
      const { width, height } = query.data;

      try {
        const mediaItem = await mediaItemsRepo.getMediaItemById(mediaItemId, {
          abortController: req.abortController
        });
        const imageUrl = await resolveMediaItemImageUrl(
          mediaItem,
          gPhotoClientRepo,
          cloudinaryClientRepo,
          width,
          height
        );
        if (!imageUrl) {
          return res.status(404).json({
            error: 'Media item not found'
          });
        }
        return res.redirect(imageUrl);
      } catch (error) {
        return handleMediaItemImageError(error, res);
      }
    })
  );

  return router;
}

function parseMediaItemId(rawMediaItemId: string): MediaItemId {
  const [clientId, objectId] = rawMediaItemId.split(':');
  return { clientId, objectId };
}

async function resolveMediaItemImageUrl(
  mediaItem: MediaItem,
  gPhotoClientRepo: GPhotosClientsRepository,
  cloudinaryClientRepo: CloudinaryClientsRepository,
  width?: number,
  height?: number
): Promise<string | null> {
  if (mediaItem.gphotos_client_id && mediaItem.gphotos_media_item_id) {
    const client = gPhotoClientRepo.getGPhotosClientById(
      mediaItem.gphotos_client_id
    );
    const gPhotosMediaItem = await client.getMediaItem(
      mediaItem.gphotos_media_item_id
    );

    if (!gPhotosMediaItem.baseUrl) {
      return null;
    }

    if (width && height) {
      return `${gPhotosMediaItem.baseUrl}=w${width}-h${height}`;
    }

    return gPhotosMediaItem.baseUrl;
  }

  if (mediaItem.cloudinary_client_id && mediaItem.cloudinary_media_item_id) {
    const cloudinaryClient = cloudinaryClientRepo.getCloudinaryClientById(
      mediaItem.cloudinary_client_id
    );
    return cloudinaryClient.getResizedImageUrl(
      mediaItem.cloudinary_media_item_id,
      width,
      height
    );
  }

  return null;
}

function handleMediaItemImageError(error: unknown, res: Response) {
  if (
    error instanceof NoGPhotosClientFoundError ||
    error instanceof NoCloudinaryClientFoundError
  ) {
    return res.status(404).json({
      error: 'No storage client found'
    });
  }

  if (
    error instanceof ReauthRequiredError ||
    error instanceof TokenRefreshTimeoutError
  ) {
    logger.error(
      { err: error },
      'Google Photos storage credentials unavailable'
    );
    return res.status(503).json({
      error: 'Google Photos storage credentials unavailable'
    });
  }

  if (axios.isAxiosError(error)) {
    const upstreamStatus = error.response?.status;
    if (upstreamStatus === 401 || upstreamStatus === 403) {
      logger.error(
        { err: error },
        'Upstream Google Photos authentication failed'
      );
      return res.status(502).json({
        error: 'Upstream Google Photos authentication failed'
      });
    }

    const errorCode = upstreamStatus ?? 500;
    const errorMessage = error.response?.data;

    return res.status(errorCode).json({
      error: errorMessage
    });
  }

  logger.error({ err: error }, 'Unexpected error fetching image');
  return res.status(500).json({
    error: 'Internal Server Error'
  });
}
