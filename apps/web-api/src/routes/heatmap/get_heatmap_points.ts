import { wrap } from 'async-middleware';
import { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import z from 'zod';
import { addRequestAbortController } from '../../middlewares/abort-controller';
import { verifyAuthentication } from '../../middlewares/authentication';
import { verifyAuthorization } from '../../middlewares/authorization';
import {
  AlbumId,
  albumIdToString,
  convertStringToAlbumId
} from '../../services/core/albums/Albums';
import { AlbumsStore } from '../../services/core/albums/BaseAlbumsStore';
import { mediaIdToString } from '../../services/core/media_items/MediaItems';
import {
  HeatmapFilter,
  HeatmapGenerator,
  Tile
} from '../../services/features/maps/HeatmapGenerator';
import { rateLimitKey } from '../../utils/rateLimitKey';

const getHeatmapPointsQuerySchema = z
  .object({
    x: z.coerce.number(),
    y: z.coerce.number(),
    z: z.coerce.number(),
    albumId: z.union([z.literal('root'), z.string().includes(':')]).optional(),
    includeSubAlbums: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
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
  heatmapGenerator: HeatmapGenerator
) {
  const router: Router = Router();

  router.get(
    '/api/v1/maps/heatmap',
    await verifyAuthentication(),
    await verifyAuthorization(),
    rateLimit({
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 100,
      keyGenerator: rateLimitKey
    }),
    addRequestAbortController(),
    wrap(async (req: Request, res: Response) => {
      const query = getHeatmapPointsQuerySchema.safeParse(req.query);

      if (!query.success) {
        return res.status(400).json({ error: 'Invalid request' });
      }

      const {
        x,
        y,
        z,
        albumId: inputAlbumId,
        includeSubAlbums,
        earliest,
        latest,
        latitude,
        longitude,
        range
      } = query.data;
      const tile: Tile = { x, y, z };

      let albumId: AlbumId | undefined = undefined;
      let albumIds: AlbumId[] | undefined = undefined;

      if (inputAlbumId) {
        const resolvedAlbumId =
          inputAlbumId === 'root'
            ? rootAlbumId
            : convertStringToAlbumId(inputAlbumId);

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

      const filter: HeatmapFilter = {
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
            : undefined
      };

      const hasFilter =
        filter.albumId !== undefined ||
        filter.albumIds !== undefined ||
        filter.earliestDateTaken !== undefined ||
        filter.latestDateTaken !== undefined ||
        filter.withinLocation !== undefined;

      const heatmap = await heatmapGenerator.getHeatmapForTile(
        tile,
        hasFilter ? filter : undefined,
        {
          abortController: req.abortController
        }
      );

      return res.status(200).json({
        points: heatmap.points.map((point) => ({
          count: point.count,
          latitude: point.latitude,
          longitude: point.longitude,
          sampledMediaItemId: mediaIdToString(point.sampledMediaItemId)
        }))
      });
    })
  );

  return router;
}
