import { AlbumId } from '../albums/Albums';
import { GPhotosCredentials } from '../storage/gphotos/GPhotosClient';

/** Lifecycle status for stored Google Photos OAuth2 credentials. */
export type GPhotosAuthStatus = 'ACTIVE' | 'REAUTH_REQUIRED';

/** Represents a Cloudinary storage account config. */
export interface CloudinaryConfig {
  /** Unique ID for this Cloudinary config. */
  id: string;

  /** Human-readable name for this Cloudinary account. */
  name: string;

  /** Cloudinary cloud name. */
  cloudName: string;

  /** Cloudinary API key. */
  apiKey: string;

  /** Cloudinary API secret. */
  apiSecret: string;

  /** Monthly credits reserved for bandwidth and transformations. */
  reservedCredits?: number;
}

/** Represents a Google Photos config. */
export interface GPhotosConfig {
  /** Unique ID for this Google Photos config. */
  id: string;

  /** The name for this GPhotos config */
  name: string;

  /** Its credentials. */
  credentials: GPhotosCredentials;

  /** Monotonically increasing version bumped on every credential update. */
  tokenVersion?: number;

  /** Highest distributed-lock fencing token that committed credentials. */
  lastFencingToken?: number;

  /** Auth health status; REAUTH_REQUIRED stops refresh loops after invalid_grant. */
  authStatus?: GPhotosAuthStatus;
}

/** Represents a MongoDB config */
export interface MongoDbConfig {
  /** Unique ID for this MongoDB configuration. */
  id: string;

  /** The name for this MongoDB config */
  name: string;

  /** The connection string to this MongoDB config. */
  connectionString: string;
}

/** Represents a request to update the GPhotos Config. */
export interface UpdateGPhotosConfigRequest {
  /** The ID of the config you want to update. */
  id: string;

  /** New credentials, if they exist. */
  newCredentials?: GPhotosCredentials;
}

/** Request to atomically commit refreshed credentials guarded by version & fencing token. */
export interface CommitRefreshedCredentialsRequest {
  /** The ID of the GPhotos config. */
  id: string;

  /** Expected tokenVersion currently stored in the config store. */
  expectedTokenVersion: number;

  /** Fencing token from the DistributedLockLease guarding this refresh. */
  fencingToken: number;

  /** Newly refreshed credentials (including expiresAt and rotated refreshToken). */
  newCredentials: GPhotosCredentials;
}

/** Request to mark a GPhotos config as requiring user re-authorization. */
export interface MarkGPhotosReauthRequiredRequest {
  /** The ID of the GPhotos config. */
  id: string;

  /** Expected tokenVersion to avoid marking freshly re-authorized credentials. */
  expectedTokenVersion: number;
}

/** Represents a Vector Store config */
export interface VectorStoreConfig {
  /** Unique ID to this vector store. */
  id: string;

  /** Name of this vector store. */
  name: string;
}

/** Represents a MongoDB Vector Store config */
export interface MongoDbVectorStoreConfig extends VectorStoreConfig {
  /** The connection string to this config. */
  connectionString: string;
}

/** Represents the config of the entire system. */
export interface ConfigStore {
  /**
   * Returns a list of MongoDB configs.
   */
  getMongoDbConfigs(): Promise<MongoDbConfig[]>;

  /**
   * Returns a list of GPhotos configs.
   */
  getGPhotosConfigs(): Promise<GPhotosConfig[]>;

  /**
   * Returns a list of Cloudinary storage configs.
   */
  getCloudinaryConfigs(): Promise<CloudinaryConfig[]>;

  /**
   * Returns a single GPhotos config by ID.
   *
   * @throws Error if no config exists for the given ID.
   */
  getGPhotosConfigById(id: string): Promise<GPhotosConfig>;

  /**
   * Updates a GPhotos config.
   *
   * @param request The request to update a particular config.
   */
  updateGPhotosConfig(request: UpdateGPhotosConfigRequest): Promise<void>;

  /**
   * Atomically commits refreshed credentials if tokenVersion matches and
   * fencingToken is strictly greater than lastFencingToken.
   * Returns true if committed, false if fenced out or superseded.
   */
  commitRefreshedCredentials(
    request: CommitRefreshedCredentialsRequest
  ): Promise<boolean>;

  /**
   * Marks a GPhotos config as REAUTH_REQUIRED if tokenVersion still matches.
   */
  markGPhotosReauthRequired(
    request: MarkGPhotosReauthRequiredRequest
  ): Promise<void>;

  /**
   * Gets the ID of the root album.
   *
   * @throws Error if there is no root album ID.
   * @returns The album ID.
   */
  getRootAlbumId(): Promise<AlbumId>;

  /**
   * Returns a list of vector store configs.
   */
  getVectorStoreConfigs(): Promise<VectorStoreConfig[]>;
}
