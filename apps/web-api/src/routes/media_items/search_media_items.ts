import { wrap } from 'async-middleware';
import { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { addRequestAbortController } from '../../middlewares/abort-controller';
import { verifyAuthentication } from '../../middlewares/authentication';
import { verifyAuthorization } from '../../middlewares/authorization';
import {
  AlbumId,
  albumIdToString,
  convertStringToAlbumId
} from '../../services/core/albums/Albums';
import { AlbumsStore } from '../../services/core/albums/BaseAlbumsStore';
import {
  ListMediaItemsRequest,
  MediaItemsStore,
  SortByDirection,
  SortByField
} from '../../services/core/media_items/BaseMediaItemsStore';
import parseEnumOrElse from '../../utils/parseEnumOrElse';
import { rateLimitKey } from '../../utils/rateLimitKey';
import { serializeMediaItem } from './utils';

const searchMediaItemsQuerySchema = z
  .object({
    albumId: z.union([z.literal('root'), z.string().includes(':')]).optional(),
    includeSubAlbums: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    pageSize: z.coerce.number().min(0).max(50).default(25),
    pageToken: z.string().optional(),
    sortBy: z.enum(SortByField).optional(),
    sortDir: z.enum(SortByDirection).optional(),
    earliest: z.iso.datetime().optional(),
    latest: z.iso.datetime().optional(),
    latitude: z.coerce.number().min(-90).max(90).optional(),
    longitude: z.coerce.number().min(-180).max(180).optional(),
    range: z.coerce.number().positive().optional()
  })
  .refine(
    (data) => {
      const geoCount = [data.latitude, data.longitude, data.range].filter(
        (v) => v !== undefined
      ).length;
      return geoCount === 0 || geoCount === 3;
    },
    {
      message: 'latitude, longitude, and range must all be provided together'
    }
  );

export default async function (
  rootAlbumId: AlbumId,
  albumsRepo: AlbumsStore,
  mediaItemsRepo: MediaItemsStore
) {
  const router: Router = Router();

  router.get(
    '/api/v1/media-items/search',
    await verifyAuthentication(),
    await verifyAuthorization(),
    rateLimit({
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 100,
      keyGenerator: rateLimitKey
    }),
    addRequestAbortController(),
    wrap(async (req: Request, res: Response) => {
      const query = searchMediaItemsQuerySchema.safeParse(req.query);

      if (!query.success) {
        return res.status(400).json({ error: 'Invalid request' });
      }

      const {
        albumId: rawAlbumId,
        includeSubAlbums,
        pageSize,
        pageToken,
        sortBy,
        sortDir,
        earliest,
        latest,
        latitude,
        longitude,
        range
      } = query.data;

      let albumId: AlbumId | undefined;
      let albumIds: AlbumId[] | undefined;

      if (rawAlbumId) {
        const resolvedAlbumId =
          rawAlbumId === 'root'
            ? rootAlbumId
            : convertStringToAlbumId(rawAlbumId);

        if (includeSubAlbums) {
          if (
            albumIdToString(resolvedAlbumId) !== albumIdToString(rootAlbumId)
          ) {
            albumIds = await albumsRepo.listDescendantAlbumIds(
              resolvedAlbumId,
              {
                abortController: req.abortController
              }
            );
          }
        } else {
          albumId = resolvedAlbumId;
        }
      }

      const listMediaItemsRequest: ListMediaItemsRequest = {
        albumId,
        albumIds,
        earliestDateTaken: earliest ? new Date(earliest) : undefined,
        latestDateTaken: latest ? new Date(latest) : undefined,
        withinLocation:
          latitude !== undefined &&
          longitude !== undefined &&
          range !== undefined
            ? {
                latitude,
                longitude,
                range
              }
            : undefined,
        pageSize,
        pageToken: pageToken ? decodeURIComponent(pageToken) : undefined,
        sortBy: {
          field: parseEnumOrElse(SortByField, sortBy, SortByField.ID),
          direction: parseEnumOrElse(
            SortByDirection,
            sortDir,
            SortByDirection.ASCENDING
          )
        }
      };
      const response = await mediaItemsRepo.listMediaItems(
        listMediaItemsRequest,
        { abortController: req.abortController }
      );

      return res.status(200).json({
        mediaItems: response.mediaItems.map(serializeMediaItem),
        nextPageToken: response.nextPageToken
          ? encodeURIComponent(response.nextPageToken)
          : undefined
      });
    })
  );

  return router;
}
