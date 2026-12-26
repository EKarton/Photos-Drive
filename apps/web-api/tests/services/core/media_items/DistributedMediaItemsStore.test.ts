import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AlbumId } from '../../../../src/services/core/albums/Albums';
import {
  MediaItemNotFoundError,
  SortBy,
  SortByDirection,
  SortByField
} from '../../../../src/services/core/media_items/BaseMediaItemsStore';
import {
  DistributedMediaItemsStore,
  sortMediaItem
} from '../../../../src/services/core/media_items/DistributedMediaItemsStore';
import {
  MediaItem,
  MediaItemId
} from '../../../../src/services/core/media_items/MediaItems';
import { MongoDbMediaItemsStore } from '../../../../src/services/core/media_items/MongoDbMediaItemsStore';

describe('DistributedMediaItemsStore', () => {
  let mongoServer1: MongoMemoryServer;
  let mongoServer2: MongoMemoryServer;
  let mongoClient1: MongoClient;
  let mongoClient2: MongoClient;

  let mediaItemsRepo: DistributedMediaItemsStore;

  beforeAll(async () => {
    // Start the in-memory MongoDB server
    mongoServer1 = await MongoMemoryServer.create();
    mongoServer2 = await MongoMemoryServer.create();
    mongoClient1 = await MongoClient.connect(mongoServer1.getUri(), {});
    mongoClient2 = await MongoClient.connect(mongoServer2.getUri(), {});

    mediaItemsRepo = new DistributedMediaItemsStore([
      new MongoDbMediaItemsStore('client1', mongoClient1),
      new MongoDbMediaItemsStore('client2', mongoClient2)
    ]);
  }, 20000);

  afterEach(async () => {
    if (mongoClient1) {
      await mongoClient1.db('photos_drive').dropDatabase();
    }
    if (mongoClient2) {
      await mongoClient2.db('photos_drive').dropDatabase();
    }
  });

  afterAll(async () => {
    if (mongoClient1) {
      await mongoClient1.close(true);
    }
    if (mongoClient2) {
      await mongoClient2.close(true);
    }
    if (mongoServer1) {
      await mongoServer1.stop({ force: true });
    }
    if (mongoServer2) {
      await mongoServer2.stop({ force: true });
    }
  }, 10000);

  describe('getStoreId', () => {
    it('should throw an error', () => {
      expect(() => mediaItemsRepo.getClientId()).toThrow(
        'Cannot get client ID from this repo'
      );
    });
  });

  describe('getMediaItemById', () => {
    const mediaItemId: MediaItemId = {
      clientId: 'client1',
      objectId: '507f1f77bcf86cd799439011'
    };

    it('should return a media item when found', async () => {
      await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439011'),
          file_name: 'test_image.jpg',
          gphotos_client_id: 'gphotos_client_1',
          gphotos_media_item_id: 'media_item_1',
          location: {
            coordinates: [40.7128, -74.006] // longitude, latitude
          },
          album_id: `407f1f77bcf86cd799439001:407f1f77bcf86cd799439002`,
          width: 1000,
          height: 2000,
          date_taken: new Date(2024, 4, 4),
          mime_type: 'image/jpeg'
        });

      const result = await mediaItemsRepo.getMediaItemById(mediaItemId);

      expect(result).toEqual({
        id: mediaItemId,
        file_name: 'test_image.jpg',
        gphotos_client_id: 'gphotos_client_1',
        gphotos_media_item_id: 'media_item_1',
        location: {
          longitude: 40.7128,
          latitude: -74.006
        },
        album_id: {
          clientId: '407f1f77bcf86cd799439001',
          objectId: '407f1f77bcf86cd799439002'
        },
        width: 1000,
        height: 2000,
        date_taken: new Date(2024, 4, 4),
        mime_type: 'image/jpeg'
      });
    });

    it('should return the media item correctly when width, height, and date_time is not set', async () => {
      await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439011'),
          file_name: 'test_image.jpg',
          gphotos_client_id: 'gphotos_client_1',
          gphotos_media_item_id: 'media_item_1',
          location: {
            coordinates: [40.7128, -74.006] // longitude, latitude
          },
          album_id: `407f1f77bcf86cd799439001:407f1f77bcf86cd799439002`,
          mime_type: 'image/jpeg'
        });

      const result = await mediaItemsRepo.getMediaItemById(mediaItemId);

      expect(result).toEqual({
        id: mediaItemId,
        file_name: 'test_image.jpg',
        gphotos_client_id: 'gphotos_client_1',
        gphotos_media_item_id: 'media_item_1',
        location: {
          longitude: 40.7128,
          latitude: -74.006
        },
        album_id: {
          clientId: '407f1f77bcf86cd799439001',
          objectId: '407f1f77bcf86cd799439002'
        },
        width: 0,
        height: 0,
        date_taken: new Date(1970, 1, 1),
        mime_type: 'image/jpeg'
      });
    });

    it('should throw MediaItemNotFoundError when media item is not found', async () => {
      const mediaItemId: MediaItemId = {
        clientId: 'client1',
        objectId: '507f1f77bcf86cd799439012' // Non-existent ID
      };

      await expect(
        mediaItemsRepo.getMediaItemById(mediaItemId)
      ).rejects.toThrow(MediaItemNotFoundError);
      await expect(
        mediaItemsRepo.getMediaItemById(mediaItemId)
      ).rejects.toThrow(`Cannot find media item with id ${mediaItemId}`);
    });
  });

  describe('bulkGetMediaItemByIds', () => {
    let id1: MediaItemId;
    let id2: MediaItemId;
    let id3: MediaItemId;

    beforeEach(async () => {
      // Insert into client1
      const inserted1 = await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          file_name: 'from_client1.jpg',
          gphotos_client_id: 'g1',
          gphotos_media_item_id: 'm1',
          album_id: 'a1:a2',
          width: 100,
          height: 200,
          date_taken: new Date('2024-01-01'),
          mime_type: 'image/jpeg'
        });
      id1 = {
        clientId: 'client1',
        objectId: inserted1.insertedId.toString()
      };

      // Insert into client2
      const inserted2 = await mongoClient2
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          file_name: 'from_client2.jpg',
          gphotos_client_id: 'g2',
          gphotos_media_item_id: 'm2',
          album_id: 'a3:a4',
          width: 300,
          height: 400,
          date_taken: new Date('2024-02-02'),
          mime_type: 'image/jpeg'
        });
      id2 = {
        clientId: 'client2',
        objectId: inserted2.insertedId.toString()
      };

      // Insert second doc into client1
      const inserted3 = await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          file_name: 'another_from_client1.jpg',
          gphotos_client_id: 'g3',
          gphotos_media_item_id: 'm3',
          album_id: 'a5:a6',
          width: 500,
          height: 600,
          date_taken: new Date('2024-03-03'),
          mime_type: 'image/jpeg'
        });
      id3 = {
        clientId: 'client1',
        objectId: inserted3.insertedId.toHexString()
      };
    });

    it('returns all matching media items from multiple clients', async () => {
      const results = await mediaItemsRepo.bulkGetMediaItemByIds([
        id1,
        id2,
        id3
      ]);
      expect(Array.isArray(results)).toBe(true);
      expect(results).toHaveLength(3);

      const byId = Object.fromEntries(results.map((r) => [r.id.objectId, r]));
      expect(byId[id1.objectId].file_name).toBe('from_client1.jpg');
      expect(byId[id2.objectId].file_name).toBe('from_client2.jpg');
      expect(byId[id3.objectId].file_name).toBe('another_from_client1.jpg');
    });

    it('returns only the items that exist if some ids are not found', async () => {
      const fakeId: MediaItemId = {
        clientId: 'client2',
        objectId: new ObjectId().toString()
      };

      const results = await mediaItemsRepo.bulkGetMediaItemByIds([id1, fakeId]);
      expect(results).toHaveLength(1);
      expect(results[0].id.objectId).toBe(id1.objectId);
    });

    it('returns empty array when no ids match', async () => {
      const fakeId1: MediaItemId = {
        clientId: 'client1',
        objectId: new ObjectId().toString()
      };
      const fakeId2: MediaItemId = {
        clientId: 'client2',
        objectId: new ObjectId().toString()
      };

      const results = await mediaItemsRepo.bulkGetMediaItemByIds([
        fakeId1,
        fakeId2
      ]);
      expect(results).toEqual([]);
    });
  });

  describe('getNumMediaItemsInAlbum', () => {
    const albumId: AlbumId = {
      clientId: 'albumClient1',
      objectId: 'albumObject1'
    };

    beforeEach(async () => {
      await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertMany([
          {
            _id: new ObjectId(),
            file_name: 'image1.jpg',
            gphotos_client_id: 'client_a',
            gphotos_media_item_id: 'media_1',
            album_id: `${albumId.clientId}:${albumId.objectId}`
          },
          {
            _id: new ObjectId(),
            file_name: 'image2.jpg',
            gphotos_client_id: 'client_a',
            gphotos_media_item_id: 'media_2',
            album_id: `${albumId.clientId}:${albumId.objectId}`
          }
        ]);
      await mongoClient2
        .db('photos_drive')
        .collection('media_items')
        .insertMany([
          {
            _id: new ObjectId(),
            file_name: 'image3.jpg',
            gphotos_client_id: 'client_a',
            gphotos_media_item_id: 'media_1',
            album_id: `${albumId.clientId}:${albumId.objectId}`
          }
        ]);
    });

    it('returns correct count', async () => {
      const count = await mediaItemsRepo.getNumMediaItemsInAlbum(albumId);
      expect(count).toBe(3);
    });
  });

  describe('listMediaItems', () => {
    const albumId1: AlbumId = {
      clientId: '407f1f77bcf86cd799439001',
      objectId: '407f1f77bcf86cd799439002'
    };
    const albumId2: AlbumId = {
      clientId: '407f1f77bcf86cd799439001',
      objectId: '407f1f77bcf86cd799439003'
    };
    const album3: AlbumId = {
      clientId: '407f1f77bcf86cd799439001',
      objectId: '407f1f77bcf86cd799439004'
    };

    beforeEach(async () => {
      // Photos 1, 2, 3, 4 are in Album 1
      await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439010'),
          file_name: 'image1.jpg',
          gphotos_client_id: 'gphotos_client_1',
          gphotos_media_item_id: 'media_item_1',
          album_id: `${albumId1.clientId}:${albumId1.objectId}`,
          location: {
            coordinates: [40.0, -70.0]
          },
          width: 1000,
          height: 2000,
          mime_type: 'image/jpeg'
        });
      await mongoClient2
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439011'),
          file_name: 'image2.jpg',
          gphotos_client_id: 'gphotos_client_2',
          gphotos_media_item_id: 'media_item_2',
          album_id: `${albumId1.clientId}:${albumId1.objectId}`,
          width: 10,
          height: 20,
          date_taken: new Date(2024, 4, 2),
          mime_type: 'image/jpeg'
        });
      await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439012'),
          file_name: 'image3.jpg',
          gphotos_client_id: 'gphotos_client_3',
          gphotos_media_item_id: 'media_item_3',
          album_id: `${albumId1.clientId}:${albumId1.objectId}`,
          width: 1000,
          height: 2000,
          date_taken: new Date(2024, 4, 3),
          mime_type: 'image/jpeg'
        });
      await mongoClient2
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439013'),
          file_name: 'image4.jpg',
          gphotos_client_id: 'gphotos_client_4',
          gphotos_media_item_id: 'media_item_4',
          album_id: `${albumId1.clientId}:${albumId1.objectId}`,
          width: 10,
          height: 20,
          date_taken: new Date(2024, 4, 4),
          mime_type: 'image/jpeg'
        });

      // Photo 5 is in Album 2
      await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439014'),
          file_name: 'image5.jpg',
          gphotos_client_id: 'gphotos_client_5',
          gphotos_media_item_id: 'media_item_5',
          album_id: `${albumId2.clientId}:${albumId2.objectId}`,
          width: 1,
          height: 2,
          date_taken: new Date(2024, 4, 5),
          mime_type: 'image/jpeg'
        });
    });

    it('should return all albums given no album ID', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        pageSize: 10,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(1970, 1, 1),
            file_name: 'image1.jpg',
            gphotos_client_id: 'gphotos_client_1',
            gphotos_media_item_id: 'media_item_1',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439010' },
            location: { latitude: -70, longitude: 40 },
            width: 1000,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 3),
            file_name: 'image3.jpg',
            gphotos_client_id: 'gphotos_client_3',
            gphotos_media_item_id: 'media_item_3',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            width: 1000,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId2,
            date_taken: new Date(2024, 4, 5),
            file_name: 'image5.jpg',
            gphotos_client_id: 'gphotos_client_5',
            gphotos_media_item_id: 'media_item_5',
            height: 2,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439014' },
            width: 1,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 2),
            file_name: 'image2.jpg',
            gphotos_client_id: 'gphotos_client_2',
            gphotos_media_item_id: 'media_item_2',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439011' },
            width: 10,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 4),
            file_name: 'image4.jpg',
            gphotos_client_id: 'gphotos_client_4',
            gphotos_media_item_id: 'media_item_4',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439013' },
            width: 10,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken:
          'client2:507f1f77bcf86cd799439013,client1:507f1f77bcf86cd799439014'
      });
    });

    it('should return all correct albums given album 2', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId2],
        pageSize: 10,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439014' },
            album_id: albumId2,
            date_taken: new Date(2024, 4, 5),
            file_name: 'image5.jpg',
            gphotos_client_id: 'gphotos_client_5',
            gphotos_media_item_id: 'media_item_5',
            height: 2,
            width: 1,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439014'
      });
    });

    it('should return response correctly given no media items found', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [album3],
        pageSize: 10,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({ mediaItems: [], nextPageToken: undefined });
    });

    it('should return response correctly given album1 and pageSize=1', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 1,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(1970, 1, 1),
            file_name: 'image1.jpg',
            gphotos_client_id: 'gphotos_client_1',
            gphotos_media_item_id: 'media_item_1',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439010' },
            location: { latitude: -70, longitude: 40 },
            width: 1000,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439010'
      });
    });

    it('should return next media item and page token correctly given album1 and pageSize=1 and sortBy=id and sortDir=ascending and the last media item ID for client 1', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439010',
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 3),
            file_name: 'image3.jpg',
            gphotos_client_id: 'gphotos_client_3',
            gphotos_media_item_id: 'media_item_3',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            width: 1000,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439012'
      });
    });

    it('should return last media item and page token correctly given album1 and pageSize=1 and sortBy=id and sortDir=descending and the last media item ID for client 1', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439010',
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 4),
            file_name: 'image4.jpg',
            gphotos_client_id: 'gphotos_client_4',
            gphotos_media_item_id: 'media_item_4',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439013' },
            width: 10,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken:
          'client2:507f1f77bcf86cd799439013,client1:507f1f77bcf86cd799439010'
      });
    });

    it('should return last media item and page token correctly given album1 and pageSize=1 and sortBy=date-taken and sortDir=ascending and the last media item ID for client 1', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439010',
        sortBy: {
          field: SortByField.DATE_TAKEN,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 2),
            file_name: 'image2.jpg',
            gphotos_client_id: 'gphotos_client_2',
            gphotos_media_item_id: 'media_item_2',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439011' },
            width: 10,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken:
          'client2:507f1f77bcf86cd799439011,client1:507f1f77bcf86cd799439010'
      });
    });

    it('should return last media item and page token correctly given album1 and pageSize=1 and sortBy=date-taken and sortDir=descending and the last media item ID for client 1', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439010',
        sortBy: {
          field: SortByField.DATE_TAKEN,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 4),
            file_name: 'image4.jpg',
            gphotos_client_id: 'gphotos_client_4',
            gphotos_media_item_id: 'media_item_4',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439013' },
            width: 10,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken:
          'client2:507f1f77bcf86cd799439013,client1:507f1f77bcf86cd799439010'
      });
    });

    it('should return no media items given album1 and pageSize=1 and page token is at the last media item IDs of each client', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 1,
        pageToken:
          'client1:507f1f77bcf86cd799439012,client2:507f1f77bcf86cd799439013',
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({ mediaItems: [] });
    });

    it('should return media items in reverse order given album1 and pageSize=10 and sortBy=id and sortOrder=descending', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 10,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 4),
            file_name: 'image4.jpg',
            gphotos_client_id: 'gphotos_client_4',
            gphotos_media_item_id: 'media_item_4',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439013' },
            width: 10,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 2),
            file_name: 'image2.jpg',
            gphotos_client_id: 'gphotos_client_2',
            gphotos_media_item_id: 'media_item_2',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439011' },
            width: 10,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 3),
            file_name: 'image3.jpg',
            gphotos_client_id: 'gphotos_client_3',
            gphotos_media_item_id: 'media_item_3',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            width: 1000,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(1970, 1, 1),
            file_name: 'image1.jpg',
            gphotos_client_id: 'gphotos_client_1',
            gphotos_media_item_id: 'media_item_1',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439010' },
            location: { latitude: -70, longitude: 40 },
            width: 1000,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken:
          'client1:507f1f77bcf86cd799439010,client2:507f1f77bcf86cd799439011'
      });
    });

    it('should return media items in order given album1 and pageSize=10 and sortBy=date-taken and sortOrder=ascending', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 10,
        sortBy: {
          field: SortByField.DATE_TAKEN,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(1970, 1, 1),
            file_name: 'image1.jpg',
            gphotos_client_id: 'gphotos_client_1',
            gphotos_media_item_id: 'media_item_1',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439010' },
            location: { latitude: -70, longitude: 40 },
            width: 1000,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 2),
            file_name: 'image2.jpg',
            gphotos_client_id: 'gphotos_client_2',
            gphotos_media_item_id: 'media_item_2',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439011' },
            width: 10,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 3),
            file_name: 'image3.jpg',
            gphotos_client_id: 'gphotos_client_3',
            gphotos_media_item_id: 'media_item_3',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            width: 1000,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 4),
            file_name: 'image4.jpg',
            gphotos_client_id: 'gphotos_client_4',
            gphotos_media_item_id: 'media_item_4',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439013' },
            width: 10,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken:
          'client2:507f1f77bcf86cd799439013,client1:507f1f77bcf86cd799439012'
      });
    });

    it('should return media items in order given album1 and pageSize=10 and sortBy=date-taken and sortOrder=descending', async () => {
      const res = await mediaItemsRepo.listMediaItems({
        albumIds: [albumId1],
        pageSize: 10,
        sortBy: {
          field: SortByField.DATE_TAKEN,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        mediaItems: [
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 4),
            file_name: 'image4.jpg',
            gphotos_client_id: 'gphotos_client_4',
            gphotos_media_item_id: 'media_item_4',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439013' },
            width: 10,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 3),
            file_name: 'image3.jpg',
            gphotos_client_id: 'gphotos_client_3',
            gphotos_media_item_id: 'media_item_3',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            width: 1000,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(2024, 4, 2),
            file_name: 'image2.jpg',
            gphotos_client_id: 'gphotos_client_2',
            gphotos_media_item_id: 'media_item_2',
            height: 20,
            id: { clientId: 'client2', objectId: '507f1f77bcf86cd799439011' },
            width: 10,
            mime_type: 'image/jpeg'
          },
          {
            album_id: albumId1,
            date_taken: new Date(1970, 1, 1),
            file_name: 'image1.jpg',
            gphotos_client_id: 'gphotos_client_1',
            gphotos_media_item_id: 'media_item_1',
            height: 2000,
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439010' },
            location: { latitude: -70, longitude: 40 },
            width: 1000,
            mime_type: 'image/jpeg'
          }
        ],
        nextPageToken:
          'client1:507f1f77bcf86cd799439010,client2:507f1f77bcf86cd799439011'
      });
    });
  });

  describe('sampleMediaItems', () => {
    let id1: MediaItemId, id2: MediaItemId, id3: MediaItemId, id4: MediaItemId;
    const albumId1: AlbumId = { clientId: 'c1', objectId: 'a1' };
    const albumId2: AlbumId = { clientId: 'c2', objectId: 'a2' };

    beforeEach(async () => {
      // Insert several items into different albums/clients
      const res1 = await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          file_name: 'img1.jpg',
          gphotos_client_id: 'g1',
          gphotos_media_item_id: 'm1',
          album_id: `${albumId1.clientId}:${albumId1.objectId}`,
          width: 100,
          height: 100,
          date_taken: new Date('2025-01-01'),
          mime_type: 'image/jpeg'
        });
      id1 = { clientId: 'client1', objectId: res1.insertedId.toString() };

      const res2 = await mongoClient1
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          file_name: 'img2.jpg',
          gphotos_client_id: 'g2',
          gphotos_media_item_id: 'm2',
          album_id: `${albumId2.clientId}:${albumId2.objectId}`,
          width: 200,
          height: 200,
          date_taken: new Date('2025-02-02'),
          mime_type: 'image/jpeg'
        });
      id2 = { clientId: 'client1', objectId: res2.insertedId.toString() };

      const res3 = await mongoClient2
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          file_name: 'img3.jpg',
          gphotos_client_id: 'g3',
          gphotos_media_item_id: 'm3',
          album_id: `${albumId1.clientId}:${albumId1.objectId}`,
          width: 300,
          height: 300,
          date_taken: new Date('2025-03-03'),
          mime_type: 'image/jpeg'
        });
      id3 = { clientId: 'client2', objectId: res3.insertedId.toString() };

      const res4 = await mongoClient2
        .db('photos_drive')
        .collection('media_items')
        .insertOne({
          file_name: 'img4.jpg',
          gphotos_client_id: 'g4',
          gphotos_media_item_id: 'm4',
          album_id: `${albumId2.clientId}:${albumId2.objectId}`,
          width: 400,
          height: 400,
          date_taken: new Date('2025-04-04'),
          mime_type: 'image/jpeg'
        });
      id4 = { clientId: 'client2', objectId: res4.insertedId.toString() };
    });

    it('returns exactly sampleSize random items', async () => {
      const results = await mediaItemsRepo.sampleMediaItems({ pageSize: 4 });

      expect(results.mediaItems).toHaveLength(4);
      expect(results.mediaItems.map((x) => x.id.objectId).sort()).toEqual(
        expect.arrayContaining([
          id1.objectId,
          id2.objectId,
          id3.objectId,
          id4.objectId
        ])
      );
    });
  });
});

describe('sortMediaItem', () => {
  const albumId: AlbumId = {
    clientId: 'albumClient1',
    objectId: 'albumObject1'
  };

  describe('sorting by ID ascending', () => {
    const sortBy: SortBy = {
      field: SortByField.ID,
      direction: SortByDirection.ASCENDING
    };

    it('returns -1 if a.id < b.id', () => {
      const a = createMediaItem('clientA', 'obj1', new Date(1970, 1, 1));
      const b = createMediaItem('clientB', 'obj2', new Date(1970, 1, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(-1);
    });

    it('returns 1 if a.id > b.id', () => {
      const a = createMediaItem('clientC', 'obj9', new Date(1970, 1, 1));
      const b = createMediaItem('clientB', 'obj2', new Date(1970, 1, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(1);
    });
  });

  describe('sorting by ID descending', () => {
    const sortBy: SortBy = {
      field: SortByField.ID,
      direction: SortByDirection.DESCENDING
    };

    it('returns -1 if a.id > b.id', () => {
      const a = createMediaItem('clientC', 'obj9', new Date(1970, 1, 1));
      const b = createMediaItem('clientB', 'obj2', new Date(1970, 1, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(-1);
    });

    it('returns 1 if a.id < b.id', () => {
      const a = createMediaItem('clientA', 'obj1', new Date(1970, 1, 1));
      const b = createMediaItem('clientB', 'obj2', new Date(1970, 1, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(1);
    });
  });

  describe('sorting by DATE_TAKEN ascending', () => {
    const sortBy: SortBy = {
      field: SortByField.DATE_TAKEN,
      direction: SortByDirection.ASCENDING
    };

    it('returns -1 if a.date_taken < b.date_taken', () => {
      const a = createMediaItem('clientA', 'obj1', new Date(2000, 0, 1));
      const b = createMediaItem('clientB', 'obj2', new Date(2001, 0, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(-1);
    });

    it('returns 1 if a.date_taken > b.date_taken', () => {
      const a = createMediaItem('clientC', 'obj3', new Date(2002, 0, 1));
      const b = createMediaItem('clientD', 'obj4', new Date(2001, 0, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(1);
    });
  });

  describe('sorting by DATE_TAKEN descending', () => {
    const sortBy: SortBy = {
      field: SortByField.DATE_TAKEN,
      direction: SortByDirection.DESCENDING
    };

    it('returns -1 if a.date_taken > b.date_taken', () => {
      const a = createMediaItem('clientA', 'obj1', new Date(2002, 0, 1));
      const b = createMediaItem('clientB', 'obj2', new Date(2001, 0, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(-1);
    });

    it('returns 1 if a.date_taken < b.date_taken', () => {
      const a = createMediaItem('clientC', 'obj3', new Date(2000, 0, 1));
      const b = createMediaItem('clientD', 'obj4', new Date(2001, 0, 1));

      expect(sortMediaItem(a, b, sortBy)).toBe(1);
    });
  });

  function createMediaItem(
    clientId: string,
    objectId: string,
    dateTaken: Date
  ): MediaItem {
    return {
      id: { clientId, objectId },
      file_name: 'file.jpg',
      gphotos_client_id: 'gphotos_client',
      gphotos_media_item_id: 'gphotos_media_id',
      album_id: albumId,
      width: 1000,
      height: 2000,
      date_taken: dateTaken,
      mime_type: 'image/jpeg'
    };
  }
});
