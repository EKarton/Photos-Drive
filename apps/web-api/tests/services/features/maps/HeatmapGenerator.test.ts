import { latLngToCell } from 'h3-js';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  AlbumId,
  albumIdToString
} from '../../../../src/services/core/albums/Albums';
import { InMemoryMongoDbClientsRepository } from '../../../../src/services/core/databases/MongoDbClientsStore';
import { DistributedMediaItemsStore } from '../../../../src/services/core/media_items/DistributedMediaItemsStore';
import {
  mediaIdToString,
  MediaItemId
} from '../../../../src/services/core/media_items/MediaItems';
import { MongoDbMediaItemsStore } from '../../../../src/services/core/media_items/MongoDbMediaItemsStore';
import {
  HeatmapGenerator,
  Tile,
  tileZoomToH3Resolution
} from '../../../../src/services/features/maps/HeatmapGenerator';
import { MapCellsRepositoryImpl } from '../../../../src/services/features/maps/MapCellsRepositoryImpl';

const MEDIA_ITEM_ID_1: MediaItemId = {
  clientId: 'client1',
  objectId: '507f1f77bcf86cd799439011'
};

const MEDIA_ITEM_ID_2: MediaItemId = {
  clientId: 'client1',
  objectId: '507f1f77bcf86cd799439012'
};

const MEDIA_ITEM_ID_3: MediaItemId = {
  clientId: 'client1',
  objectId: '507f1f77bcf86cd799439013'
};

const ALBUM_ID_1: AlbumId = {
  clientId: 'client1',
  objectId: 'album1'
};

const ALBUM_ID_2: AlbumId = {
  clientId: 'client1',
  objectId: 'album2'
};

describe('HeatmapGenerator', () => {
  let mongoServer1: MongoMemoryServer;
  let mongoClient1: MongoClient;
  let heatmapGenerator: HeatmapGenerator;

  beforeAll(async () => {
    mongoServer1 = await MongoMemoryServer.create();
    mongoClient1 = await MongoClient.connect(mongoServer1.getUri(), {});

    const mongoDbClientsRepo = new InMemoryMongoDbClientsRepository([
      ['client1', mongoClient1]
    ]);
    const mapCellsRepo = new MapCellsRepositoryImpl(mongoDbClientsRepo);
    const mediaItemsStore = new DistributedMediaItemsStore([
      new MongoDbMediaItemsStore('client1', mongoClient1)
    ]);
    heatmapGenerator = new HeatmapGenerator(mapCellsRepo, mediaItemsStore);
  }, 20000);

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
  }, 20000);

  it('returns heatmap points given data exists in the region', async () => {
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_1,
      40.72,
      -74.05,
      ALBUM_ID_1,
      new Date('2024-01-01T00:00:00.000Z')
    );
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_2,
      40.74434432061207,
      -74.00057852268219,
      ALBUM_ID_1,
      new Date('2024-06-01T00:00:00.000Z')
    );
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_3,
      40.77004083960827,
      -74.02383582932607,
      ALBUM_ID_2,
      new Date('2025-01-01T00:00:00.000Z')
    );

    const tile: Tile = { x: 602, y: 769, z: 11 };
    const result = await heatmapGenerator.getHeatmapForTile(tile, undefined);

    expect(result.points.length).toEqual(2);
    const point1 = result.points.find(
      (point) => point.sampledMediaItemId.objectId == MEDIA_ITEM_ID_1.objectId
    );
    expect(point1).toEqual({
      cellId: '882a10705bfffff',
      count: 1,
      latitude: expect.closeTo(40.72, 10),
      longitude: expect.closeTo(-74.05, 10),
      sampledMediaItemId: MEDIA_ITEM_ID_1
    });
    const point2 = result.points.find(
      (point) => point.sampledMediaItemId.objectId == MEDIA_ITEM_ID_3.objectId
    );
    expect(point2).toEqual({
      cellId: '882a107247fffff',
      count: 1,
      latitude: expect.closeTo(40.77004083960827, 10),
      longitude: expect.closeTo(-74.02383582932607, 10),
      sampledMediaItemId: MEDIA_ITEM_ID_3
    });
  });

  it('returns points that belong to an album if albumIds is passed', async () => {
    await insertMediaItemToDatabase(MEDIA_ITEM_ID_1, 40.72, -74.05, ALBUM_ID_1);
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_2,
      40.74434432061207,
      -74.00057852268219,
      ALBUM_ID_1
    );
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_3,
      40.77004083960827,
      -74.02383582932607,
      ALBUM_ID_2
    );

    const tile: Tile = { x: 602, y: 769, z: 11 };
    const result = await heatmapGenerator.getHeatmapForTile(tile, {
      albumIds: [ALBUM_ID_2]
    });

    expect(result.points.length).toEqual(1);
    expect(result.points[0]).toEqual({
      cellId: '882a107247fffff',
      count: 1,
      latitude: expect.closeTo(40.77004083960827, 10),
      longitude: expect.closeTo(-74.02383582932607, 10),
      sampledMediaItemId: MEDIA_ITEM_ID_3
    });
  });

  it('anchors low-zoom points to the sampled photo coordinate instead of the H3 cell center', async () => {
    // Honolulu, Hawaii (Oahu) — at z=1 (H3 res 1), the hexagon center is in the ocean
    const oahuLat = 21.3069;
    const oahuLng = -157.8583;
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_1,
      oahuLat,
      oahuLng,
      ALBUM_ID_1
    );

    const tile: Tile = { x: 0, y: 0, z: 1 };
    const result = await heatmapGenerator.getHeatmapForTile(tile, undefined);

    expect(result.points).toHaveLength(1);
    expect(result.points[0].latitude).toBeCloseTo(oahuLat, 10);
    expect(result.points[0].longitude).toBeCloseTo(oahuLng, 10);
  });

  it('falls back to H3 cell center when sampled media item is missing or has no location', async () => {
    // Insert only map_cells without a matching media_items doc
    for (let zoom = 0; zoom <= 15; zoom++) {
      await mongoClient1
        .db('photos_drive')
        .collection('map_cells')
        .insertOne({
          cell_id: latLngToCell(40.72, -74.05, zoom),
          album_id: albumIdToString(ALBUM_ID_1),
          media_item_id: mediaIdToString(MEDIA_ITEM_ID_1),
          date_taken: new Date('2024-05-01T00:00:00.000Z')
        });
    }

    const tile: Tile = { x: 602, y: 769, z: 11 };
    const result = await heatmapGenerator.getHeatmapForTile(tile, undefined);

    expect(result.points).toHaveLength(1);
    expect(result.points[0]).toEqual({
      cellId: '882a10705bfffff',
      count: 1,
      latitude: expect.closeTo(40.71906772293747, 10),
      longitude: expect.closeTo(-74.05082492547461, 10),
      sampledMediaItemId: MEDIA_ITEM_ID_1
    });
  });

  it('filters heatmap points by date range and withinLocation', async () => {
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_1,
      40.72,
      -74.05,
      ALBUM_ID_1,
      new Date('2024-01-01T00:00:00.000Z')
    );
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_3,
      40.77004083960827,
      -74.02383582932607,
      ALBUM_ID_2,
      new Date('2025-05-01T00:00:00.000Z')
    );

    const tile: Tile = { x: 602, y: 769, z: 11 };

    // Date filter matches only MEDIA_ITEM_ID_3
    const dateFiltered = await heatmapGenerator.getHeatmapForTile(tile, {
      earliestDateTaken: new Date('2025-01-01T00:00:00.000Z')
    });
    expect(dateFiltered.points).toHaveLength(1);
    expect(dateFiltered.points[0].sampledMediaItemId).toEqual(MEDIA_ITEM_ID_3);

    // Location filter centered near MEDIA_ITEM_ID_1 (500m radius) excludes MEDIA_ITEM_ID_3 (~7km away)
    const locationFiltered = await heatmapGenerator.getHeatmapForTile(tile, {
      withinLocation: {
        latitude: 40.72,
        longitude: -74.05,
        range: 500
      }
    });
    expect(locationFiltered.points).toHaveLength(1);
    expect(locationFiltered.points[0].sampledMediaItemId).toEqual(
      MEDIA_ITEM_ID_1
    );

    // Location filter far away short-circuits to empty
    const farAway = await heatmapGenerator.getHeatmapForTile(tile, {
      withinLocation: {
        latitude: 35.6895,
        longitude: 139.6917,
        range: 1000
      }
    });
    expect(farAway).toEqual({ points: [] });
  });

  it('returns empty heatmap if no cells returned', async () => {
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_1,
      40.714236894670336,
      -74.00616064667702,
      ALBUM_ID_1
    );

    const tile: Tile = { x: 1, y: 2, z: 3 };
    const result = await heatmapGenerator.getHeatmapForTile(tile, undefined);

    expect(result).toEqual({ points: [] });
  });

  it('returns empty heatmap if no cells returned and it is zoomed in', async () => {
    await insertMediaItemToDatabase(
      MEDIA_ITEM_ID_1,
      40.714236894670336,
      -74.00616064667702,
      ALBUM_ID_1
    );

    const tile: Tile = { x: 1, y: 2, z: 20 };
    const result = await heatmapGenerator.getHeatmapForTile(tile, undefined);

    expect(result).toEqual({ points: [] });
  });

  it('maps tile zoom levels to bounded H3 resolutions without cell explosion', () => {
    expect(tileZoomToH3Resolution(0)).toEqual(1);
    expect(tileZoomToH3Resolution(1)).toEqual(1);
    expect(tileZoomToH3Resolution(2)).toEqual(2);
    expect(tileZoomToH3Resolution(3)).toEqual(2);
    expect(tileZoomToH3Resolution(10)).toEqual(7);
    expect(tileZoomToH3Resolution(11)).toEqual(8);
    expect(tileZoomToH3Resolution(14)).toEqual(10);
    expect(tileZoomToH3Resolution(16)).toEqual(12);
    expect(tileZoomToH3Resolution(22)).toEqual(12);
  });

  async function insertMediaItemToDatabase(
    mediaItemId: MediaItemId,
    latitude: number,
    longitude: number,
    albumId: AlbumId,
    dateTaken: Date = new Date('2024-05-01T00:00:00.000Z')
  ) {
    await mongoClient1
      .db('photos_drive')
      .collection('media_items')
      .insertOne({
        _id: new ObjectId(mediaItemId.objectId),
        file_name: `${mediaItemId.objectId}.jpg`,
        gphotos_client_id: 'gphotosClient1',
        gphotos_media_item_id: `gphotos_${mediaItemId.objectId}`,
        album_id: albumIdToString(albumId),
        width: 1000,
        height: 800,
        date_taken: dateTaken,
        mime_type: 'image/jpeg',
        location: {
          type: 'Point',
          coordinates: [longitude, latitude]
        }
      });

    for (let zoom = 0; zoom <= 15; zoom++) {
      await mongoClient1
        .db('photos_drive')
        .collection('map_cells')
        .insertOne({
          cell_id: latLngToCell(latitude, longitude, zoom),
          album_id: albumIdToString(albumId),
          media_item_id: mediaIdToString(mediaItemId),
          date_taken: dateTaken
        });
    }
  }
});
