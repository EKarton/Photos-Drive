/* eslint-disable security/detect-non-literal-fs-filename */
/* eslint-disable security/detect-object-injection */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as ini from 'ini';
import logger from '../../../utils/logger';
import { AlbumId } from '../albums/Albums';
import { DistributedLockFromFile } from '../locks/DistributedLockFromFile';
import { GPhotosCredentials } from '../storage/gphotos/GPhotosClient';
import {
  CloudinaryConfig,
  CommitRefreshedCredentialsRequest,
  ConfigStore,
  GPhotosAuthStatus,
  GPhotosConfig,
  MarkGPhotosReauthRequiredRequest,
  MongoDbConfig,
  MongoDbVectorStoreConfig,
  UpdateGPhotosConfigRequest,
  VectorStoreConfig
} from './ConfigStore';

/** The valid section types in the config */
export enum SectionTypes {
  MONGODB_CONFIG = 'mongodb_config',
  GPHOTOS_CONFIG = 'gphotos_config',
  CLOUDINARY_CONFIG = 'cloudinary_config',
  ROOT_ALBUM = 'root_album',
  MONGODB_VECTOR_STORE_CONFIG = 'mongodb_vector_store_config'
}

/** The config type */
type INIParseResult = Record<string, Record<string, string | number | boolean>>;

const INI_WRITE_LOCK_KEY = 'ini_write';
const INI_WRITE_LOCK_TTL_SECONDS = 15;
const INI_WRITE_MAX_WAIT_MS = 10_000;
const INI_WRITE_POLL_MS = 25;

/** Implementation of {@code Vault} read from a file. */
export class ConfigStoreFromFile implements ConfigStore {
  private _configFilePath: string;
  private _writeLockStore: DistributedLockFromFile;

  constructor(configFilePath: string) {
    this._configFilePath = configFilePath;
    this._writeLockStore = new DistributedLockFromFile(configFilePath);
    // Validate the file is readable on construction (preserves fail-fast behavior).
    this.readConfigFromDisk();
  }

  private readConfigFromDisk(): INIParseResult {
    return ini.parse(fs.readFileSync(this._configFilePath, 'utf-8'));
  }

  async getMongoDbConfigs(): Promise<MongoDbConfig[]> {
    const config = this.readConfigFromDisk();
    const configs: MongoDbConfig[] = [];

    for (const sectionId in config) {
      if (config[sectionId]['type'] !== SectionTypes.MONGODB_CONFIG) {
        continue;
      }

      const rawConfigs = config[sectionId];
      configs.push({
        id: sectionId,
        name: rawConfigs['name'] as string,
        connectionString: rawConfigs['read_only_connection_string'] as string
      });
    }

    return configs;
  }

  async getGPhotosConfigs(): Promise<GPhotosConfig[]> {
    const config = this.readConfigFromDisk();
    const configs: GPhotosConfig[] = [];

    for (const sectionId in config) {
      if (config[sectionId].type !== SectionTypes.GPHOTOS_CONFIG) {
        continue;
      }

      configs.push(this.parseGPhotosSection(sectionId, config[sectionId]));
    }

    return configs;
  }

  async getCloudinaryConfigs(): Promise<CloudinaryConfig[]> {
    const config = this.readConfigFromDisk();
    const configs: CloudinaryConfig[] = [];

    for (const sectionId in config) {
      if (config[sectionId].type !== SectionTypes.CLOUDINARY_CONFIG) {
        continue;
      }

      const section = config[sectionId];
      const rawReserved = section['reserved_credits'];
      const parsedReserved =
        rawReserved !== undefined ? Number.parseFloat(String(rawReserved)) : 5;
      configs.push({
        id: sectionId,
        name: section['name'] as string,
        cloudName: section['cloud_name'] as string,
        apiKey: section['api_key'] as string,
        apiSecret: section['api_secret'] as string,
        reservedCredits: Number.isFinite(parsedReserved) ? parsedReserved : 5
      });
    }

    return configs;
  }

  async getGPhotosConfigById(id: string): Promise<GPhotosConfig> {
    const config = this.readConfigFromDisk();
    const section = this.requireGPhotosSection(config, id);
    return this.parseGPhotosSection(id, section);
  }

  async updateGPhotosConfig(
    request: UpdateGPhotosConfigRequest
  ): Promise<void> {
    await this.withAtomicWrite((config) => {
      const section = this.requireGPhotosSection(config, request.id);

      if (!request.newCredentials) {
        return false;
      }

      const currentVersion = this.parseIntField(section['token_version'], 0);
      this.writeCanonicalCredentials(section, request.newCredentials);
      section['token_version'] = String(currentVersion + 1);
      section['auth_status'] = 'ACTIVE';
      return true;
    });
  }

  async commitRefreshedCredentials(
    request: CommitRefreshedCredentialsRequest
  ): Promise<boolean> {
    let committed = false;
    await this.withAtomicWrite((config) => {
      const section = this.requireGPhotosSection(config, request.id);
      const currentVersion = this.parseIntField(section['token_version'], 0);
      const currentFencing = this.parseIntField(
        section['last_fencing_token'],
        0
      );

      if (
        currentVersion !== request.expectedTokenVersion ||
        currentFencing >= request.fencingToken
      ) {
        return false;
      }

      this.writeCanonicalCredentials(section, request.newCredentials);
      section['token_version'] = String(currentVersion + 1);
      section['last_fencing_token'] = String(request.fencingToken);
      section['auth_status'] = 'ACTIVE';
      committed = true;
      return true;
    });
    return committed;
  }

  async markGPhotosReauthRequired(
    request: MarkGPhotosReauthRequiredRequest
  ): Promise<void> {
    await this.withAtomicWrite((config) => {
      const section = this.requireGPhotosSection(config, request.id);
      const currentVersion = this.parseIntField(section['token_version'], 0);
      if (currentVersion !== request.expectedTokenVersion) {
        return false;
      }

      section['auth_status'] = 'REAUTH_REQUIRED';
      return true;
    });
  }

  async getRootAlbumId(): Promise<AlbumId> {
    const config = this.readConfigFromDisk();
    for (const sectionId in config) {
      if (config[sectionId].type !== SectionTypes.ROOT_ALBUM) {
        continue;
      }

      return {
        clientId: (config[sectionId]['client_id'] as string).trim(),
        objectId: (config[sectionId]['object_id'] as string).trim()
      };
    }

    throw new Error('Cannot find root album');
  }

  async getVectorStoreConfigs(): Promise<VectorStoreConfig[]> {
    const config = this.readConfigFromDisk();
    const configs: VectorStoreConfig[] = [];

    for (const sectionId in config) {
      if (
        config[sectionId]['type'] === SectionTypes.MONGODB_VECTOR_STORE_CONFIG
      ) {
        const vectorStoreConfig: MongoDbVectorStoreConfig = {
          id: sectionId,
          name: config[sectionId]['name'] as string,
          connectionString: config[sectionId][
            'read_only_connection_string'
          ] as string
        };
        configs.push(vectorStoreConfig);
      }
    }

    return configs;
  }

  private requireGPhotosSection(
    config: INIParseResult,
    id: string
  ): Record<string, string | number | boolean> {
    if (!(id in config)) {
      throw new Error(`Cannot find config ${id}`);
    }

    const section = config[id];
    if (section['type'] !== SectionTypes.GPHOTOS_CONFIG) {
      throw new Error(`${id} is not a GPhotos config`);
    }

    return section;
  }

  private parseGPhotosSection(
    sectionId: string,
    section: Record<string, string | number | boolean>
  ): GPhotosConfig {
    // Support canonical CLI keys (read_write_*) with fallback to legacy Web API
    // keys (read_write_credentials_*).
    const rawExpiresAt = section['read_write_expires_at'] as string | undefined;
    const creds: GPhotosCredentials = {
      token: (section['read_write_token'] ??
        section['read_write_credentials_token']) as string,
      refreshToken: (section['read_write_refresh_token'] ??
        section['read_write_credentials_refresh_token']) as string,
      tokenUri: (section['read_write_token_uri'] ??
        section['read_write_credentials_token_uri']) as string,
      clientId: (section['read_write_client_id'] ??
        section['read_write_credentials_client_id']) as string,
      clientSecret: (section['read_write_client_secret'] ??
        section['read_write_credentials_client_secret']) as string,
      ...(rawExpiresAt ? { expiresAt: new Date(rawExpiresAt) } : {})
    };

    const authStatus: GPhotosAuthStatus =
      section['auth_status'] === 'REAUTH_REQUIRED'
        ? 'REAUTH_REQUIRED'
        : 'ACTIVE';

    return {
      id: sectionId,
      name: section['name'] as string,
      credentials: creds,
      tokenVersion: this.parseIntField(section['token_version'], 0),
      lastFencingToken: this.parseIntField(section['last_fencing_token'], 0),
      authStatus
    };
  }

  private writeCanonicalCredentials(
    section: Record<string, string | number | boolean>,
    creds: GPhotosCredentials
  ): void {
    // Normalize to canonical CLI keys and remove legacy duplicate keys.
    delete section['read_write_credentials_token'];
    delete section['read_write_credentials_refresh_token'];
    delete section['read_write_credentials_token_uri'];
    delete section['read_write_credentials_client_id'];
    delete section['read_write_credentials_client_secret'];

    section['read_write_token'] = creds.token;
    section['read_write_refresh_token'] = creds.refreshToken;
    section['read_write_token_uri'] = creds.tokenUri;
    section['read_write_client_id'] = creds.clientId;
    section['read_write_client_secret'] = creds.clientSecret;

    if (creds.expiresAt) {
      section['read_write_expires_at'] = creds.expiresAt.toISOString();
    } else {
      delete section['read_write_expires_at'];
    }
  }

  private parseIntField(
    raw: string | number | boolean | undefined,
    fallback: number
  ): number {
    if (raw === undefined) {
      return fallback;
    }
    const parsed = Number.parseInt(String(raw), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  private async withAtomicWrite(
    mutate: (config: INIParseResult) => boolean
  ): Promise<void> {
    const owner = randomUUID();
    const deadline = Date.now() + INI_WRITE_MAX_WAIT_MS;
    let lease = await this._writeLockStore.tryAcquire({
      lockKey: INI_WRITE_LOCK_KEY,
      owner,
      ttlSeconds: INI_WRITE_LOCK_TTL_SECONDS
    });

    while (!lease && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, INI_WRITE_POLL_MS));
      lease = await this._writeLockStore.tryAcquire({
        lockKey: INI_WRITE_LOCK_KEY,
        owner,
        ttlSeconds: INI_WRITE_LOCK_TTL_SECONDS
      });
    }

    if (!lease) {
      throw new Error(
        `Timed out waiting for INI write lock on ${this._configFilePath}`
      );
    }

    try {
      const config = this.readConfigFromDisk();
      const shouldFlush = mutate(config);
      if (shouldFlush) {
        await this.atomicFlush(config);
      }
    } finally {
      try {
        await this._writeLockStore.release({
          lockKey: INI_WRITE_LOCK_KEY,
          owner,
          fencingToken: lease.fencingToken
        });
      } catch (releaseErr) {
        logger.warn(
          { err: releaseErr },
          `Failed to release INI write lock on ${this._configFilePath}`
        );
      }
    }
  }

  private formatIniValue(raw: string | number | boolean): string {
    const str = String(raw);
    // Only quote values that ini.parse would otherwise truncate or misparse
    // (inline comment markers ; / #, newlines, leading/trailing whitespace, or
    // leading quotes). Avoid quoting `=` so MongoDB Atlas URIs remain unquoted
    // and directly readable by Python configparser.
    if (/[;#\r\n]|^\s|\s$|^["']/.test(str)) {
      return JSON.stringify(str);
    }
    return str;
  }

  private serializeIni(config: INIParseResult): string {
    const sections: string[] = [];
    for (const [sectionId, entries] of Object.entries(config)) {
      const lines = [`[${sectionId}]`];
      for (const [key, value] of Object.entries(entries)) {
        lines.push(`${key}=${this.formatIniValue(value)}`);
      }
      sections.push(lines.join('\n'));
    }
    return `${sections.join('\n\n')}\n`;
  }

  private async atomicFlush(config: INIParseResult): Promise<void> {
    const updatedIniString = this.serializeIni(config);
    const tmpPath = `${this._configFilePath}.tmp.${process.pid}.${randomUUID()}`;
    const handle = await fs.promises.open(tmpPath, 'w');
    try {
      await handle.writeFile(updatedIniString, 'utf-8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(tmpPath, this._configFilePath);
  }
}
