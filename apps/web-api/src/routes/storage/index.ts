import { Router } from 'express';
import { GPhotosClientsRepository } from '../../services/core/storage/gphotos/GPhotosClientsRepository';
import getStorageMediaItemDetails from './get_storage_media_item_details';
import getGPhotosMediaItemDetails from './gphotos/get_gphotos_media_item_details';

export default async function (gPhotoClientRepo: GPhotosClientsRepository) {
  const router: Router = Router();

  router.use(await getGPhotosMediaItemDetails(gPhotoClientRepo));
  router.use(await getStorageMediaItemDetails(gPhotoClientRepo));

  return router;
}
