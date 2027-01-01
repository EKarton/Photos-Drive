import { Server } from 'http';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import compression from 'compression';
import cors from 'cors';
import express, { Application, NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { MongoClient } from 'mongodb';
import expressLogger from 'pino-http';
import { AppConfig, getAppConfig } from './app_config';
import albumsRouter from './routes/albums';
import authRouter from './routes/authentication';
import healthRouter from './routes/health';
import mapsRouter from './routes/heatmap';
import mediaItemsRouter from './routes/media_items';
import storageRouter from './routes/storage';
import { AlbumsStore } from './services/core/albums/BaseAlbumsStore';
import { DistributedAlbumsStore } from './services/core/albums/DistributedAlbumsStore';
import { MongoDbAlbumsStore } from './services/core/albums/MongoDbAlbumsStore';
import { ConfigStore } from './services/core/config/ConfigStore';
import { ConfigStoreFromFile } from './services/core/config/ConfigStoreFromFile';
import { ConfigStoreFromMongoDb } from './services/core/config/ConfigStoreFromMongoDb';
import {
  MongoDbClientsStore,
  MongoDbClientsStoreImpl
} from './services/core/databases/MongoDbClientsStore';
import { DistributedLockFromFile } from './services/core/locks/DistributedLockFromFile';
import { DistributedLockFromMongoDb } from './services/core/locks/DistributedLockFromMongoDb';
import { DistributedLockStore } from './services/core/locks/DistributedLockStore';
import { MediaItemsStore } from './services/core/media_items/BaseMediaItemsStore';
import { DistributedMediaItemsStore } from './services/core/media_items/DistributedMediaItemsStore';
import { MongoDbMediaItemsStore } from './services/core/media_items/MongoDbMediaItemsStore';
import { CloudinaryClientsRepository } from './services/core/storage/cloudinary/CloudinaryClientsRepository';
import { GPhotosClientsRepository } from './services/core/storage/gphotos/GPhotosClientsRepository';
import { configToVectorStore } from './services/features/llm/vector_stores/configToVectorStore';
import { DistributedVectorStore } from './services/features/llm/vector_stores/DistributedVectorStore';
import { HeatmapGenerator } from './services/features/maps/HeatmapGenerator';
import { MapCellsRepository } from './services/features/maps/MapCellsRepository';
import { MapCellsRepositoryImpl } from './services/features/maps/MapCellsRepositoryImpl';
import logger from './utils/logger';
import { rateLimitKey } from './utils/rateLimitKey';

export class App {
  private app: Application;
  private appConfig: AppConfig;

  private config?: ConfigStore;
  private lockStore?: DistributedLockStore;
  private vaultMongoClient?: MongoClient;
  private mongoDbClientsRepository?: MongoDbClientsStore;
  private gPhotosClientsRepository?: GPhotosClientsRepository;
  private cloudinaryClientsRepository?: CloudinaryClientsRepository;
  private albumsStore?: AlbumsStore;
  private mediaItemsStore?: MediaItemsStore;
  private mapCellsRepository?: MapCellsRepository;
  private heatmapGenerator?: HeatmapGenerator;
  private vectorStore?: DistributedVectorStore;
  private server?: Server;

  constructor() {
    this.app = express();
    this.appConfig = getAppConfig();
  }

  async run() {
    if (this.appConfig.vaultFilePath) {
      this.config = new ConfigStoreFromFile(this.appConfig.vaultFilePath);
      this.lockStore = new DistributedLockFromFile(
        this.appConfig.vaultFilePath
      );
    } else if (this.appConfig.vaultMongoDb) {
      this.vaultMongoClient = new MongoClient(this.appConfig.vaultMongoDb);
      this.config = new ConfigStoreFromMongoDb(this.vaultMongoClient);
      this.lockStore = new DistributedLockFromMongoDb(this.vaultMongoClient);
    } else {
      throw new Error(
        'Vault file path or vault mongo db env var needs to be set!'
      );
    }

    this.mongoDbClientsRepository =
      await MongoDbClientsStoreImpl.buildFromVault(this.config);
    this.gPhotosClientsRepository =
      await GPhotosClientsRepository.buildFromVault(
        this.config,
        this.lockStore
      );
    this.cloudinaryClientsRepository =
      await CloudinaryClientsRepository.buildFromVault(this.config);

    this.albumsStore = new DistributedAlbumsStore(
      this.mongoDbClientsRepository
        .listClients()
        .map(
          ([clientId, mongoClient]) =>
            new MongoDbAlbumsStore(clientId, mongoClient)
        )
    );

    this.mediaItemsStore = new DistributedMediaItemsStore(
      this.mongoDbClientsRepository
        .listClients()
        .map(
          ([clientId, mongoClient]) =>
            new MongoDbMediaItemsStore(clientId, mongoClient)
        )
    );
    this.mapCellsRepository = new MapCellsRepositoryImpl(
      this.mongoDbClientsRepository
    );
    this.heatmapGenerator = new HeatmapGenerator(
      this.mapCellsRepository,
      this.mediaItemsStore
    );

    this.vectorStore = new DistributedVectorStore(
      (await this.config.getVectorStoreConfigs()).map((config) =>
        configToVectorStore(config)
      )
    );

    const rootAlbumId = await this.config.getRootAlbumId();

    if (this.appConfig.trustProxyHops > 0) {
      this.app.set('trust proxy', this.appConfig.trustProxyHops);
    }
    this.app.use(helmet());
    this.app.use(compression({ level: 1, threshold: 2048 }));
    this.app.use(express.json());
    this.app.use(expressLogger());
    this.app.use(
      cors({
        origin: this.appConfig.corsFrontendEndpoint,
        optionsSuccessStatus: 200
      })
    );
    // Global pre-auth IP rate limit so unauthenticated traffic cannot flood
    // JWT verification or downstream handlers.
    this.app.use(
      rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 1500,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: rateLimitKey
      })
    );

    this.app.use(healthRouter());
    this.app.use(await authRouter());
    this.app.use(
      await albumsRouter(rootAlbumId, this.albumsStore, this.mediaItemsStore)
    );
    this.app.use(
      await mediaItemsRouter(
        rootAlbumId,
        this.albumsStore,
        this.mediaItemsStore,
        this.gPhotosClientsRepository,
        this.vectorStore,
        this.cloudinaryClientsRepository
      )
    );
    this.app.use(
      await storageRouter(
        this.gPhotosClientsRepository,
        this.cloudinaryClientsRepository
      )
    );
    this.app.use(
      await mapsRouter(rootAlbumId, this.albumsStore, this.heatmapGenerator)
    );

    this.app.use(
      (err: Error, _req: Request, res: Response, _next: NextFunction) => {
        const activeSpan = trace.getActiveSpan();
        if (activeSpan) {
          activeSpan.recordException(err);
          activeSpan.setStatus({
            code: SpanStatusCode.ERROR,
            message: err.message
          });
        }
        logger.error({ err }, 'Unhandled error');
        res.status(500).send({ error: 'Internal Server Error' });
      }
    );

    this.server = this.app.listen(this.appConfig.serverPort, () =>
      logger.info(`Server running on Port ${this.appConfig.serverPort}`)
    );
  }

  async shutdown() {
    if (this.server) {
      await new Promise<void>((resolve, reject) => {
        this.server?.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    }
    const clients = this.mongoDbClientsRepository?.listClients();
    if (clients) {
      await Promise.all(clients.map(([_, client]) => client.close()));
    }
    if (this.vaultMongoClient) {
      await this.vaultMongoClient.close();
    }
  }
}
