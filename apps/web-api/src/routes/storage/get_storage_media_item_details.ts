import { wrap } from 'async-middleware';
import axios from 'axios';
import { Response, Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { verifyAuthentication } from '../../middlewares/authentication';
import { verifyAuthorization } from '../../middlewares/authorization';
import { CloudinaryClientsRepository } from '../../services/core/storage/cloudinary/CloudinaryClientsRepository';
import { MediaItem as GPhotosMediaItem } from '../../services/core/storage/gphotos/GMediaItems';
import {
  GPhotosClientsRepository,
  NoGPhotosClientFoundError
} from '../../services/core/storage/gphotos/GPhotosClientsRepository';
import {
  ReauthRequiredError,
  TokenRefreshTimeoutError
} from '../../services/core/storage/gphotos/TokenRefreshCoordinator';
import { StorageMediaItemDetails } from '../../services/core/storage/StorageMediaItem';
import logger from '../../utils/logger';
import { rateLimitKey } from '../../utils/rateLimitKey';

const StorageMediaItemParamsSchema = z.object({
  storageMediaItemId: z.string().regex(/^[\w-]+:[\w:-]+$/)
});

export default async function (
  gPhotoClientRepo: GPhotosClientsRepository,
  cloudinaryClientRepo: CloudinaryClientsRepository
) {
  const router: Router = Router();

  router.get(
    '/api/v1/storage/media-items/:storageMediaItemId',
    await verifyAuthentication(),
    await verifyAuthorization(),
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 1200,
      keyGenerator: rateLimitKey
    }),
    wrap(async (req, res) => {
      const params = StorageMediaItemParamsSchema.safeParse(req.params);
      if (!params.success) {
        return res.status(400).json({ error: 'Invalid storage media item ID' });
      }

      const { clientId, remoteMediaItemId } = parseStorageMediaItemRef(
        params.data.storageMediaItemId
      );

      try {
        const details = await resolveStorageMediaItemDetails(
          clientId,
          remoteMediaItemId,
          gPhotoClientRepo,
          cloudinaryClientRepo
        );
        if (!details) {
          return res.status(404).json({ error: 'Media item not found' });
        }
        return res.status(200).json(details);
      } catch (err) {
        return handleStorageMediaItemError(err, res);
      }
    })
  );

  return router;
}

function parseStorageMediaItemRef(storageMediaItemId: string): {
  clientId: string;
  remoteMediaItemId: string;
} {
  const firstColonIdx = storageMediaItemId.indexOf(':');
  return {
    clientId: storageMediaItemId.slice(0, firstColonIdx),
    remoteMediaItemId: storageMediaItemId.slice(firstColonIdx + 1)
  };
}

async function resolveStorageMediaItemDetails(
  clientId: string,
  remoteMediaItemId: string,
  gPhotoClientRepo: GPhotosClientsRepository,
  cloudinaryClientRepo: CloudinaryClientsRepository
): Promise<StorageMediaItemDetails | null> {
  if (cloudinaryClientRepo.hasCloudinaryClient(clientId)) {
    const client = cloudinaryClientRepo.getCloudinaryClientById(clientId);
    return client.getStorageMediaItemDetails(remoteMediaItemId);
  }

  const client = gPhotoClientRepo.getGPhotosClientById(clientId);
  const mediaItem = await client.getMediaItem(remoteMediaItemId);
  if (!mediaItem.baseUrl) {
    return null;
  }

  return toGPhotosStorageDetails(mediaItem, mediaItem.baseUrl);
}

function toGPhotosStorageDetails(
  mediaItem: GPhotosMediaItem,
  baseUrl: string
): StorageMediaItemDetails {
  const isImage = mediaItem.mimeType.startsWith('image');
  const width = mediaItem.mediaMetadata.width
    ? Number(mediaItem.mediaMetadata.width)
    : undefined;
  const height = mediaItem.mediaMetadata.height
    ? Number(mediaItem.mediaMetadata.height)
    : undefined;
  const fullUrl = isImage
    ? width && height
      ? `${baseUrl}=w${width}-h${height}`
      : baseUrl
    : `${baseUrl}=dv`;
  const downloadUrl = isImage ? `${baseUrl}=d` : `${baseUrl}=dv`;

  return {
    thumbnailUrl: baseUrl,
    fullUrl,
    downloadUrl,
    mimeType: mediaItem.mimeType,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {})
  };
}

function handleStorageMediaItemError(err: unknown, res: Response) {
  if (err instanceof NoGPhotosClientFoundError) {
    return res.status(404).json({
      error: 'Storage client not found'
    });
  }

  if (
    err instanceof ReauthRequiredError ||
    err instanceof TokenRefreshTimeoutError
  ) {
    logger.error({ err }, 'Storage credentials unavailable');
    return res.status(503).json({
      error: 'Storage credentials unavailable'
    });
  }

  if (axios.isAxiosError(err)) {
    const upstreamStatus = err.response?.status;
    if (upstreamStatus === 401 || upstreamStatus === 403) {
      logger.error({ err }, 'Upstream storage authentication failed');
      return res.status(502).json({
        error: 'Upstream storage authentication failed'
      });
    }

    const errorCode = upstreamStatus ?? 500;
    return res.status(errorCode).json({
      error: err.response?.data
    });
  }

  logger.error({ err }, 'Unexpected error fetching storage media item');
  return res.status(500).json({
    error: (err as Error)?.message
  });
}
