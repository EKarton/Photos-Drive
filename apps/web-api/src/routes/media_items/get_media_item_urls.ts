import { wrap } from 'async-middleware';
import axios from 'axios';
import { Request, Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { addRequestAbortController } from '../../middlewares/abort-controller';
import { verifyAuthentication } from '../../middlewares/authentication';
import { verifyAuthorization } from '../../middlewares/authorization';
import { MongoDbClientNotFoundError } from '../../services/core/databases/MongoDbClientsStore';
import {
  MediaItemNotFoundError,
  MediaItemsStore
} from '../../services/core/media_items/BaseMediaItemsStore';
import {
  MediaItem,
  MediaItemId
} from '../../services/core/media_items/MediaItems';
import {
  CloudinaryClientsRepository,
  NoCloudinaryClientFoundError
} from '../../services/core/storage/cloudinary/CloudinaryClientsRepository';
import { MediaItem as GPhotosMediaItem } from '../../services/core/storage/gphotos/GMediaItems';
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

export interface MediaItemUrls {
  thumbnailUrl: string;
  fullUrl: string;
  downloadUrl: string;
}

const getMediaItemUrlsParamsSchema = z.object({
  id: z.string().regex(/^[\w-]+:[\w-]+$/)
});

export default async function (
  mediaItemsRepo: MediaItemsStore,
  gPhotoClientRepo: GPhotosClientsRepository,
  cloudinaryClientRepo: CloudinaryClientsRepository = new CloudinaryClientsRepository()
) {
  const router: Router = Router();

  router.get(
    '/api/v1/media-items/:id/urls',
    await verifyAuthentication(),
    await verifyAuthorization(),
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 1200,
      keyGenerator: rateLimitKey
    }),
    addRequestAbortController(),
    wrap(async (req: Request, res: Response) => {
      const params = getMediaItemUrlsParamsSchema.safeParse(req.params);
      if (!params.success) {
        return res.status(400).json({ error: 'Invalid media item ID format' });
      }

      const mediaItemId = parseMediaItemId(params.data.id);

      try {
        const mediaItem = await mediaItemsRepo.getMediaItemById(mediaItemId, {
          abortController: req.abortController
        });
        const urls = await resolveMediaItemUrls(
          mediaItem,
          gPhotoClientRepo,
          cloudinaryClientRepo
        );
        if (!urls) {
          return res.status(404).json({ error: 'Media item not found' });
        }

        return res.status(200).json(urls);
      } catch (err) {
        return handleMediaItemUrlsError(err, res);
      }
    })
  );

  return router;
}

function parseMediaItemId(rawMediaItemId: string): MediaItemId {
  const [clientId, objectId] = rawMediaItemId.split(':');
  return { clientId, objectId };
}

async function resolveMediaItemUrls(
  mediaItem: MediaItem,
  gPhotoClientRepo: GPhotosClientsRepository,
  cloudinaryClientRepo: CloudinaryClientsRepository
): Promise<MediaItemUrls | null> {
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

    return buildGPhotosMediaItemUrls(
      mediaItem,
      gPhotosMediaItem,
      gPhotosMediaItem.baseUrl
    );
  }

  if (mediaItem.cloudinary_client_id && mediaItem.cloudinary_media_item_id) {
    const cloudinaryClient = cloudinaryClientRepo.getCloudinaryClientById(
      mediaItem.cloudinary_client_id
    );
    return cloudinaryClient.getMediaItemUrls(
      mediaItem.cloudinary_media_item_id
    );
  }

  return null;
}

function buildGPhotosMediaItemUrls(
  mediaItem: MediaItem,
  gPhotosMediaItem: GPhotosMediaItem,
  baseUrl: string
): MediaItemUrls {
  const mimeType =
    mediaItem.mime_type && mediaItem.mime_type !== 'none'
      ? mediaItem.mime_type
      : gPhotosMediaItem.mimeType;
  const isImage = mimeType.startsWith('image');
  const width =
    mediaItem.width ||
    (gPhotosMediaItem.mediaMetadata.width
      ? Number(gPhotosMediaItem.mediaMetadata.width)
      : 0);
  const height =
    mediaItem.height ||
    (gPhotosMediaItem.mediaMetadata.height
      ? Number(gPhotosMediaItem.mediaMetadata.height)
      : 0);
  const fullUrl = isImage
    ? width && height
      ? `${baseUrl}=w${width}-h${height}`
      : baseUrl
    : `${baseUrl}=dv`;
  const downloadUrl = isImage ? `${baseUrl}=d` : `${baseUrl}=dv`;

  return {
    thumbnailUrl: baseUrl,
    fullUrl,
    downloadUrl
  };
}

function handleMediaItemUrlsError(err: unknown, res: Response) {
  if (
    err instanceof MongoDbClientNotFoundError ||
    err instanceof MediaItemNotFoundError
  ) {
    return res.status(404).json({ error: 'Media item not found' });
  }

  if (
    err instanceof NoGPhotosClientFoundError ||
    err instanceof NoCloudinaryClientFoundError
  ) {
    return res.status(404).json({ error: 'Storage client not found' });
  }

  if (
    err instanceof ReauthRequiredError ||
    err instanceof TokenRefreshTimeoutError
  ) {
    logger.error({ err }, 'Storage credentials unavailable');
    return res.status(503).json({ error: 'Storage credentials unavailable' });
  }

  if (axios.isAxiosError(err)) {
    const upstreamStatus = err.response?.status;
    if (upstreamStatus === 401 || upstreamStatus === 403) {
      logger.error({ err }, 'Upstream storage authentication failed');
      return res
        .status(502)
        .json({ error: 'Upstream storage authentication failed' });
    }

    const errorCode = upstreamStatus ?? 500;
    return res.status(errorCode).json({ error: err.response?.data });
  }

  logger.error({ err }, 'Unexpected error fetching media item URLs');
  return res.status(500).json({ error: 'Internal Server Error' });
}
