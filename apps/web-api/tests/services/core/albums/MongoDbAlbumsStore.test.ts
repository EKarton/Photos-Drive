import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AlbumId } from '../../../../src/services/core/albums/Albums';
import {
  AlbumNotFoundError,
  SortByDirection,
  SortByField
} from '../../../../src/services/core/albums/BaseAlbumsStore';
import { MongoDbAlbumsStore } from '../../../../src/services/core/albums/MongoDbAlbumsStore';

describe('MongoDbAlbumsStore', () => {
  let mongoServer1: MongoMemoryServer;
  let mongoClient1: MongoClient;

  let albumsRepo: MongoDbAlbumsStore;

  beforeAll(async () => {
    // Start the in-memory MongoDB server
    mongoServer1 = await MongoMemoryServer.create();
    mongoClient1 = await MongoClient.connect(mongoServer1.getUri(), {});

    albumsRepo = new MongoDbAlbumsStore('client1', mongoClient1);
  }, 10000);

  afterEach(async () => {
    if (mongoClient1) {
      await mongoClient1.db('photos_drive').dropDatabase();
    }
  });

  afterAll(async () => {
    if (mongoClient1) {
      await mongoClient1.close(true);
    }
    if (mongoServer1) {
      await mongoServer1.stop({ force: true });
    }
  }, 10000);

  describe('getAlbumById', () => {
    beforeEach(async () => {
      // Set up the database and collection
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439010'),
          name: 'Test Album',
          parent_album_id: null
        });

      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439011'),
          name: 'Test Album',
          parent_album_id: 'client1:507f1f77bcf86cd799439010'
        });
    });

    it('should return an album correctly for an album with a parent album', async () => {
      const albumId: AlbumId = {
        clientId: 'client2',
        objectId: '507f1f77bcf86cd799439011'
      };

      const result = await albumsRepo.getAlbumById(albumId);

      expect(result).toEqual({
        id: albumId,
        name: 'Test Album',
        parent_album_id: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439010'
        }
      });
    });

    it('should return an album correctly for an album without a parent album', async () => {
      const albumId: AlbumId = {
        clientId: 'client1',
        objectId: '507f1f77bcf86cd799439010'
      };

      const result = await albumsRepo.getAlbumById(albumId);

      expect(result).toEqual({
        id: albumId,
        name: 'Test Album',
        parent_album_id: undefined
      });
    });

    it('should throw AlbumNotFoundError when album is not found', async () => {
      const albumId: AlbumId = {
        clientId: 'client1',
        objectId: '507f1f77bcf86cd799439012' // Non-existent ID
      };

      await expect(albumsRepo.getAlbumById(albumId)).rejects.toThrow(
        AlbumNotFoundError
      );
      await expect(albumsRepo.getAlbumById(albumId)).rejects.toThrow(
        `Cannot find album with id ${albumId}`
      );
    });
  });

  describe('getNumAlbumsInAlbum', () => {
    beforeEach(async () => {
      /**
       * Structure:
       * client1:
       *   - parent album: client1:parent1
       *   - 2 child albums with parent_album_id = client1:parent1
       */
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertMany([
          {
            _id: new ObjectId('507f1f77bcf86cd799439050'),
            name: 'Child 1',
            parent_album_id: 'client1:parent1'
          },
          {
            _id: new ObjectId('507f1f77bcf86cd799439051'),
            name: 'Child 2',
            parent_album_id: 'client1:parent1'
          }
        ]);
    });

    it('should return the correct number of child albums across clients', async () => {
      const parentAlbumId: AlbumId = {
        clientId: 'client1',
        objectId: 'parent1'
      };

      const result = await albumsRepo.getNumAlbumsInAlbum(parentAlbumId);

      expect(result).toBe(2);
    });

    it('should return 0 when no albums have the specified parent_album_id', async () => {
      const parentAlbumId: AlbumId = {
        clientId: 'client1',
        objectId: 'nonexistent'
      };

      const result = await albumsRepo.getNumAlbumsInAlbum(parentAlbumId);

      expect(result).toBe(0);
    });
  });

  describe('listAlbums', () => {
    beforeEach(async () => {
      /**
       * Builds this tree structure:
       *
       * └── client1: Archives
       *     └── client2: Photos
       *         ├── client1: 2010
       *         ├── client1: 2011
       *         ├── client1: 2012
       *         └── client1: 2013
       */
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439010'),
          name: 'Archives',
          parent_album_id: ''
        });
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439011'),
          name: 'Photos',
          parent_album_id: 'client1:507f1f77bcf86cd799439010'
        });
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439012'),
          name: '2010',
          parent_album_id: 'client1:507f1f77bcf86cd799439011'
        });
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439013'),
          name: '2011',
          parent_album_id: 'client1:507f1f77bcf86cd799439011'
        });
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439014'),
          name: '2012',
          parent_album_id: 'client1:507f1f77bcf86cd799439011'
        });
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertOne({
          _id: new ObjectId('507f1f77bcf86cd799439015'),
          name: '2014',
          parent_album_id: 'client1:507f1f77bcf86cd799439011'
        });
    });

    it('should return albums correctly', async () => {
      const res = await albumsRepo.listAlbums({
        pageSize: 1,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439010' },
            name: 'Archives',
            parent_album_id: undefined
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439010'
      });
    });

    it('should return response correctly given no albums found', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client4',
          objectId: '1111111111111'
        },
        pageSize: 1,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({ albums: [], nextPageToken: undefined });
    });

    it('should return albums correctly given parent album "Archives" and pageSize=1', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439010'
        },
        pageSize: 10,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439011' },
            name: 'Photos',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439010'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439011'
      });
    });

    it('should return albums and page token correctly given parent album "Photos" and pageSize=5', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 5,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            name: '2010',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439013' },
            name: '2011',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439014' },
            name: '2012',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439015' },
            name: '2014',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439015'
      });
    });

    it('should return next album and page token correctly given parent album "Photos" and pageSize=1 and sortBy=id and 2012 as last album ID for client 1', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439014',
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439015' },
            name: '2014',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439015'
      });
    });

    it('should return last album given parent album "Photos" and pageSize=1 and sortBy=id and sortDir=Descending and last album ID for client 1', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439014',
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439013' },
            name: '2011',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439013'
      });
    });

    it('should return next album and page token correctly given parent album "Photos" and pageSize=1 and sortBy=name and 2012 as last album ID for client 1', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439014',
        sortBy: {
          field: SortByField.NAME,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439015' },
            name: '2014',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439015'
      });
    });

    it('should return last album given parent album "Photos" and pageSize=1 and sortBy=name and sortDir=Descending and last album ID for client 1', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439014',
        sortBy: {
          field: SortByField.NAME,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439013' },
            name: '2011',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439013'
      });
    });

    it('should return no albums given parent album "Photos" and page token is at the last album IDs of each client', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 1,
        pageToken: 'client1:507f1f77bcf86cd799439015',
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        albums: []
      });
    });

    it('should return albums in reverse order given sortBy=id and sortOrder = descending', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 10,
        sortBy: {
          field: SortByField.ID,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439015' },
            name: '2014',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439014' },
            name: '2012',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439013' },
            name: '2011',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            name: '2010',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439012'
      });
    });

    it('should return albums in order given sortBy=name and sortOrder=ascending', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 10,
        sortBy: {
          field: SortByField.NAME,
          direction: SortByDirection.ASCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            name: '2010',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439013' },
            name: '2011',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439014' },
            name: '2012',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439015' },
            name: '2014',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439015'
      });
    });

    it('should return albums in order given sortBy=name and sortOrder=descending', async () => {
      const res = await albumsRepo.listAlbums({
        parentAlbumId: {
          clientId: 'client1',
          objectId: '507f1f77bcf86cd799439011'
        },
        pageSize: 10,
        sortBy: {
          field: SortByField.NAME,
          direction: SortByDirection.DESCENDING
        }
      });

      expect(res).toEqual({
        albums: [
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439015' },
            name: '2014',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439014' },
            name: '2012',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439013' },
            name: '2011',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          },
          {
            id: { clientId: 'client1', objectId: '507f1f77bcf86cd799439012' },
            name: '2010',
            parent_album_id: {
              clientId: 'client1',
              objectId: '507f1f77bcf86cd799439011'
            }
          }
        ],
        nextPageToken: 'client1:507f1f77bcf86cd799439012'
      });
    });
  });

  describe('findChildAlbumIds and listDescendantAlbumIds', () => {
    const rootId: AlbumId = {
      clientId: 'client1',
      objectId: '507f1f77bcf86cd799439010'
    };
    const childId: AlbumId = {
      clientId: 'client1',
      objectId: '507f1f77bcf86cd799439011'
    };
    const grandChildId1: AlbumId = {
      clientId: 'client1',
      objectId: '507f1f77bcf86cd799439012'
    };
    const grandChildId2: AlbumId = {
      clientId: 'client1',
      objectId: '507f1f77bcf86cd799439013'
    };

    beforeEach(async () => {
      await mongoClient1
        .db('photos_drive')
        .collection('albums')
        .insertMany([
          {
            _id: new ObjectId(rootId.objectId),
            name: 'Root',
            parent_album_id: null
          },
          {
            _id: new ObjectId(childId.objectId),
            name: 'Child',
            parent_album_id: `client1:${rootId.objectId}`
          },
          {
            _id: new ObjectId(grandChildId1.objectId),
            name: 'Grandchild 1',
            parent_album_id: `client1:${childId.objectId}`
          },
          {
            _id: new ObjectId(grandChildId2.objectId),
            name: 'Grandchild 2',
            parent_album_id: `client1:${childId.objectId}`
          }
        ]);
    });

    it('findChildAlbumIds returns empty array when given empty input', async () => {
      expect(await albumsRepo.findChildAlbumIds([])).toEqual([]);
    });

    it('findChildAlbumIds returns direct children for multiple parent IDs', async () => {
      const children = await albumsRepo.findChildAlbumIds([rootId, childId]);
      expect(children).toHaveLength(3);
      expect(children).toEqual(
        expect.arrayContaining([childId, grandChildId1, grandChildId2])
      );
    });

    it('listDescendantAlbumIds returns album and all nested descendants', async () => {
      const descendants = await albumsRepo.listDescendantAlbumIds(rootId);
      expect(descendants).toHaveLength(4);
      expect(descendants).toEqual(
        expect.arrayContaining([rootId, childId, grandChildId1, grandChildId2])
      );
    });

    it('listDescendantAlbumIds returns only the album itself for a leaf', async () => {
      const descendants =
        await albumsRepo.listDescendantAlbumIds(grandChildId1);
      expect(descendants).toEqual([grandChildId1]);
    });
  });
});
