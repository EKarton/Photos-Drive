import axios from 'axios';
import qs from 'qs';
import checkNotNull from '../../../../utils/checkNotNull';
import logger from '../../../../utils/logger';
import { GPhotosConfig } from '../../config/ConfigStore';
import { MediaItem } from './GMediaItems';

/** Represents the credentials of a Google Photos client. */
export type GPhotosCredentials = {
  /** The access token. */
  token: string;

  /** The refresh token. */
  refreshToken: string;

  /** The token uri to fetch new tokens. */
  tokenUri: string;

  /** The client ID. */
  clientId: string;

  /** The client secret. */
  clientSecret: string;

  /** Optional access token expiration timestamp (UTC). */
  expiresAt?: Date;
};

/** Optional coordination and timing settings for {@code GPhotosClient}. */
export type GPhotosClientOptions = {
  /** Initial persisted tokenVersion for versioned pull checks. */
  tokenVersion?: number;

  /** Proactive refresh margin before expiresAt in ms (default: 5 min + 0..60s jitter). */
  proactiveRefreshMarginMs?: number;

  /** Timeout for upstream POST /token requests in ms (default: 10s). */
  oauthHttpTimeoutMs?: number;

  /** Optional distributed refresh coordinator delegate. */
  coordinatedRefresh?: (
    failedVersion: number,
    doOAuthRefresh: (
      currentCredentials: GPhotosCredentials
    ) => Promise<GPhotosCredentials>
  ) => Promise<GPhotosConfig>;
};

const DEFAULT_PROACTIVE_MARGIN_MS = 300_000;
const DEFAULT_PROACTIVE_JITTER_MS = 60_000;
const DEFAULT_OAUTH_HTTP_TIMEOUT_MS = 10_000;

/**
 * A class that represents an account on Google Photos.
 * It should be able to do the same stuff as in {@link https://developers.google.com/photos/library/reference/rest}.
 */
export class GPhotosClient {
  private name: string;
  private credentials: GPhotosCredentials;
  private tokenVersion: number;
  private proactiveRefreshMarginMs: number;
  private oauthHttpTimeoutMs: number;
  private coordinatedRefresh?: GPhotosClientOptions['coordinatedRefresh'];
  private refreshListener?: RefreshCredentialsListener;
  private inFlightLocalRefresh?: Promise<void>;

  /**
   * Constructs the {@code GPhotosClient} class.
   * @param name the name of the Google Photos account.
   * @param initialCredentials the initial account credentials.
   * @param options optional coordination, timeout, and proactive-expiry settings.
   */
  constructor(
    name: string,
    initialCredentials: GPhotosCredentials,
    options: GPhotosClientOptions = {}
  ) {
    this.name = name;
    this.credentials = initialCredentials;
    this.tokenVersion = options.tokenVersion ?? 0;
    this.proactiveRefreshMarginMs =
      options.proactiveRefreshMarginMs ??
      DEFAULT_PROACTIVE_MARGIN_MS +
        Math.floor(Math.random() * DEFAULT_PROACTIVE_JITTER_MS);
    this.oauthHttpTimeoutMs =
      options.oauthHttpTimeoutMs ?? DEFAULT_OAUTH_HTTP_TIMEOUT_MS;
    this.coordinatedRefresh = options.coordinatedRefresh;
  }

  /** Returns the name of the Google Photos client */
  public getName(): string {
    return this.name;
  }

  /** Returns the credentials. */
  public getCredentials(): GPhotosCredentials {
    return { ...this.credentials };
  }

  /** Sets the credentials. */
  public setCredentials(newCredentials: GPhotosCredentials) {
    this.credentials = newCredentials;
  }

  /** Sets the refresh listener. */
  public setRefreshCredentialsListener(listener: RefreshCredentialsListener) {
    this.refreshListener = listener;
  }

  private async exchangeRefreshToken(
    creds: GPhotosCredentials
  ): Promise<GPhotosCredentials> {
    const uri = creds.tokenUri;
    const requestBody = {
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token'
    };
    const headers = {
      'content-type': 'application/x-www-form-urlencoded'
    };

    logger.info(`Fetching new token for account ${this.name}`);
    const response = await axios.post(uri, qs.stringify(requestBody), {
      headers,
      timeout: this.oauthHttpTimeoutMs
    });

    const newAccessToken = checkNotNull(response.data['access_token']);
    const rotatedRefreshToken =
      typeof response.data['refresh_token'] === 'string' &&
      response.data['refresh_token'].length > 0
        ? response.data['refresh_token']
        : creds.refreshToken;
    const rawExpiresIn = response.data['expires_in'];
    const parsedExpiresIn =
      typeof rawExpiresIn === 'number'
        ? rawExpiresIn
        : typeof rawExpiresIn === 'string' && rawExpiresIn.trim().length > 0
          ? Number(rawExpiresIn)
          : Number.NaN;
    const expiresAt =
      Number.isFinite(parsedExpiresIn) && parsedExpiresIn > 0
        ? new Date(Date.now() + parsedExpiresIn * 1000)
        : undefined;

    const { expiresAt: _ignoredOldExpiry, ...baseCreds } = creds;
    return {
      ...baseCreds,
      token: newAccessToken,
      refreshToken: rotatedRefreshToken,
      ...(expiresAt ? { expiresAt } : {})
    };
  }

  private isNearExpiry(): boolean {
    if (!this.credentials.expiresAt) {
      return false;
    }
    return (
      Date.now() >=
      this.credentials.expiresAt.getTime() - this.proactiveRefreshMarginMs
    );
  }

  /** Refreshes the access token. */
  async refreshCredentials(failedVersion?: number): Promise<void> {
    const targetFailedVersion = failedVersion ?? this.tokenVersion;

    if (this.coordinatedRefresh) {
      const updated = await this.coordinatedRefresh(
        targetFailedVersion,
        (freshCreds) => this.exchangeRefreshToken(freshCreds)
      );
      const nextVersion = updated.tokenVersion ?? this.tokenVersion;
      if (nextVersion >= this.tokenVersion) {
        this.credentials = updated.credentials;
        this.tokenVersion = nextVersion;
      }
      return;
    }

    if (this.tokenVersion > targetFailedVersion) {
      return;
    }

    if (this.inFlightLocalRefresh) {
      return this.inFlightLocalRefresh;
    }

    const refreshPromise = this.runLocalRefresh().finally(() => {
      this.inFlightLocalRefresh = undefined;
    });
    this.inFlightLocalRefresh = refreshPromise;
    return refreshPromise;
  }

  private async runLocalRefresh(): Promise<void> {
    await this.refreshListener?.beforeRefresh();

    try {
      this.credentials = await this.exchangeRefreshToken(this.credentials);
      this.tokenVersion += 1;
      await this.refreshListener?.afterRefresh();
    } catch (error) {
      await this.refreshListener?.afterRefresh(error as Error);
      throw error;
    }
  }

  /**
   * Gets the media item details for a given media item id.
   * Proactively refreshes if within the expiry margin, and refreshes + retries once on 401.
   *
   * @param mediaItemId the id of the media item.
   * @returns the details of the media item.
   */
  public async getMediaItem(mediaItemId: string): Promise<MediaItem> {
    const url = `https://photoslibrary.googleapis.com/v1/mediaItems/${encodeURIComponent(mediaItemId)}`;

    if (this.isNearExpiry()) {
      await this.refreshCredentials(this.tokenVersion);
    }

    const versionUsed = this.tokenVersion;
    const tokenUsed = this.credentials.token;

    try {
      const response = await axios.get(url, {
        headers: {
          Authorization: `Bearer ${tokenUsed}`
        }
      });
      return response.data as MediaItem;
    } catch (error) {
      // If the error is an AxiosError and the status is 401, try refreshing the credentials
      if (axios.isAxiosError(error) && error.response?.status === 401) {
        logger.info(
          `Access token expired for ${this.name}. Refreshing token and retrying...`
        );
        await this.refreshCredentials(versionUsed);

        // Retry the request with the new token
        const retryResponse = await axios.get(url, {
          headers: {
            Authorization: `Bearer ${this.credentials.token}`
          }
        });
        return retryResponse.data as MediaItem;
      }

      // If the error was not a 401, rethrow it
      throw error;
    }
  }
}

/** An event listener for whenever the GPhotosClient refreshes the access token. */
export interface RefreshCredentialsListener {
  /**
   * Called right before refreshing the access token.
   * It will wait until the return value resolves before refreshing the access token.
   */
  beforeRefresh: () => Promise<void>;

  /**
   * Called right after refreshing the access token.
   * It will wait until the return value resolves before completing refreshing the access token.
   *
   * @param err If there was an error, it would pass the error here.
   */
  afterRefresh: (err?: Error) => Promise<void>;
}
