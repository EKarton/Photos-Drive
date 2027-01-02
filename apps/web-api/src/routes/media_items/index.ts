import { Router } from 'express';
import { AlbumId } from '../../services/core/albums/Albums';
import { AlbumsStore } from '../../services/core/albums/BaseAlbumsStore';
import { MediaItemsStore } from '../../services/core/media_items/BaseMediaItemsStore';
import { CloudinaryClientsRepository } from '../../services/core/storage/cloudinary/CloudinaryClientsRepository';
import { GPhotosClientsRepository } from '../../services/core/storage/gphotos/GPhotosClientsRepository';
import { BaseVectorStore } from '../../services/features/llm/vector_stores/BaseVectorStore';
import bulkGetMediaItemDetails from './bulk_get_media_item_details';
import getMediaItemDetails from './get_media_item_details';
import getMediaItemImage from './get_media_item_image';
import getMediaItemUrls from './get_media_item_urls';
import sampleMediaItems from './sample_media_items';
import searchMediaItems from './search_media_items';
import vectorSearchMediaItems from './vector_search_media_items';

export default async function (
  rootAlbumId: AlbumId,
  albumsRepo: AlbumsStore,
  mediaItemsRepo: MediaItemsStore,
  gPhotoClientRepo: GPhotosClientsRepository,
  vectorStore: BaseVectorStore,
  cloudinaryClientRepo: CloudinaryClientsRepository = new CloudinaryClientsRepository()
) {
  const router: Router = Router();

  router.use(await bulkGetMediaItemDetails(mediaItemsRepo));
  router.use(await sampleMediaItems(mediaItemsRepo));
  router.use(await searchMediaItems(rootAlbumId, albumsRepo, mediaItemsRepo));
  router.use(await vectorSearchMediaItems(mediaItemsRepo, vectorStore));
  router.use(await getMediaItemDetails(mediaItemsRepo));
  router.use(
    await getMediaItemImage(
      mediaItemsRepo,
      gPhotoClientRepo,
      cloudinaryClientRepo
    )
  );
  router.use(
    await getMediaItemUrls(
      mediaItemsRepo,
      gPhotoClientRepo,
      cloudinaryClientRepo
    )
  );

  return router;
}
