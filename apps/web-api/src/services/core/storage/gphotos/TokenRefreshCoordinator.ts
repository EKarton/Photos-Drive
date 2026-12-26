import { randomUUID } from 'crypto';
import { performance } from 'perf_hooks';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import axios from 'axios';
import logger from '../../../../utils/logger';
import { ConfigStore, GPhotosConfig } from '../../config/ConfigStore';
import { DistributedLockStore } from '../../locks/DistributedLockStore';
import { GPhotosCredentials } from './GPhotosClient';

/** Raised when a Google Photos account's refresh token was revoked (invalid_grant). */
export class ReauthRequiredError extends Error {
  public readonly accountId: string;

  constructor(accountId: string) {
    super(
      `Google Photos account ${accountId} requires re-authorization via CLI`
    );
    this.name = 'ReauthRequiredError';
    this.accountId = accountId;
  }
}

/** Raised when waiting for another process's token refresh exceeds the max wait window. */
export class TokenRefreshTimeoutError extends Error {
  public readonly accountId: string;

  constructor(accountId: string) {
    super(`Timed out waiting for token refresh for account ${accountId}`);
    this.name = 'TokenRefreshTimeoutError';
    this.accountId = accountId;
  }
}

export type TokenRefreshCoordinatorOptions = {
  leaseTtlSeconds?: number;
  leaseHeadroomSeconds?: number;
  waitPollInitialMs?: number;
  waitPollMaxMs?: number;
  maxWaitMs?: number;
  reauthRecheckCooldownMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
};

type CachedAccountState = {
  config: GPhotosConfig;
  reauthCheckedAtMs?: number;
};

const DEFAULT_LEASE_TTL_SECONDS = 30;
const DEFAULT_LEASE_HEADROOM_SECONDS = 15;
const DEFAULT_WAIT_POLL_INITIAL_MS = 100;
const DEFAULT_WAIT_POLL_MAX_MS = 500;
const DEFAULT_MAX_WAIT_MS = 35_000;
const DEFAULT_REAUTH_RECHECK_COOLDOWN_MS = 5_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isInvalidGrantError(err: unknown): boolean {
  if (!axios.isAxiosError(err) || err.response?.status !== 400) {
    return false;
  }
  const data = err.response.data as { error?: unknown } | undefined;
  return data?.error === 'invalid_grant';
}

/**
 * Coordinates OAuth2 token refreshes across both in-process concurrent requests
 * (Layer 1 singleflight) and distributed workers/processes (Layer 2 DistributedLockStore
 * with monotonic fencing tokens and Layer 3 versioned pull).
 */
export class TokenRefreshCoordinator {
  private _configStore: ConfigStore;
  private _lockStore: DistributedLockStore;
  private _inFlight = new Map<string, Promise<GPhotosConfig>>();
  private _cached = new Map<string, CachedAccountState>();

  private _leaseTtlSeconds: number;
  private _leaseHeadroomSeconds: number;
  private _waitPollInitialMs: number;
  private _waitPollMaxMs: number;
  private _maxWaitMs: number;
  private _reauthRecheckCooldownMs: number;
  private _sleepFn: (ms: number) => Promise<void>;
  private _randomFn: () => number;

  constructor(
    configStore: ConfigStore,
    lockStore: DistributedLockStore,
    options: TokenRefreshCoordinatorOptions = {}
  ) {
    this._configStore = configStore;
    this._lockStore = lockStore;
    this._leaseTtlSeconds =
      options.leaseTtlSeconds ?? DEFAULT_LEASE_TTL_SECONDS;
    this._leaseHeadroomSeconds =
      options.leaseHeadroomSeconds ?? DEFAULT_LEASE_HEADROOM_SECONDS;
    this._waitPollInitialMs =
      options.waitPollInitialMs ?? DEFAULT_WAIT_POLL_INITIAL_MS;
    this._waitPollMaxMs = options.waitPollMaxMs ?? DEFAULT_WAIT_POLL_MAX_MS;
    this._maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this._reauthRecheckCooldownMs =
      options.reauthRecheckCooldownMs ?? DEFAULT_REAUTH_RECHECK_COOLDOWN_MS;
    this._sleepFn = options.sleepFn ?? defaultSleep;
    this._randomFn = options.randomFn ?? Math.random;
  }

  /**
   * Ensures fresh credentials for {@code accountId} given the {@code failedVersion}
   * that triggered refresh. Guarantees at most one upstream OAuth call per refresh
   * generation across all threads, workers, replicas, and CLI instances.
   */
  async ensureFreshCredentials(
    accountId: string,
    failedVersion: number,
    doOAuthRefresh: (
      currentCredentials: GPhotosCredentials
    ) => Promise<GPhotosCredentials>
  ): Promise<GPhotosConfig> {
    const cached = this._cached.get(accountId);
    if (cached) {
      if (this.isFreshAndActive(cached.config, failedVersion)) {
        return cached.config;
      }
      if (
        cached.config.authStatus === 'REAUTH_REQUIRED' &&
        cached.reauthCheckedAtMs !== undefined &&
        Date.now() - cached.reauthCheckedAtMs < this._reauthRecheckCooldownMs
      ) {
        throw new ReauthRequiredError(accountId);
      }
    }

    const existing = this._inFlight.get(accountId);
    if (existing) {
      return existing;
    }

    const promise = this.coordinateRefresh(
      accountId,
      failedVersion,
      doOAuthRefresh
    ).finally(() => {
      this._inFlight.delete(accountId);
    });
    this._inFlight.set(accountId, promise);
    return promise;
  }

  private async coordinateRefresh(
    accountId: string,
    failedVersion: number,
    doOAuthRefresh: (
      currentCredentials: GPhotosCredentials
    ) => Promise<GPhotosCredentials>
  ): Promise<GPhotosConfig> {
    // Quick DB version check before contending on distributed lock.
    const initial = await this._configStore.getGPhotosConfigById(accountId);
    if (this.isFreshAndActive(initial, failedVersion)) {
      this.setCachedActive(accountId, initial);
      return initial;
    }
    if (initial.authStatus === 'REAUTH_REQUIRED') {
      this.setCachedReauth(accountId, initial);
      throw new ReauthRequiredError(accountId);
    }

    const lockKey = `token_refresh:${accountId}`;
    const deadline = Date.now() + this._maxWaitMs;
    let pollMs = this._waitPollInitialMs;

    while (Date.now() < deadline) {
      const owner = randomUUID();
      const lease = await this._lockStore.tryAcquire({
        lockKey,
        owner,
        ttlSeconds: this._leaseTtlSeconds
      });

      if (lease) {
        let freshVersion = failedVersion;
        try {
          // Double-check DB version after acquiring the lock.
          const fresh = await this._configStore.getGPhotosConfigById(accountId);
          if (this.isFreshAndActive(fresh, failedVersion)) {
            this.setCachedActive(accountId, fresh);
            return fresh;
          }
          if (fresh.authStatus === 'REAUTH_REQUIRED') {
            this.setCachedReauth(accountId, fresh);
            throw new ReauthRequiredError(accountId);
          }

          freshVersion = fresh.tokenVersion ?? 0;

          const elapsedSeconds =
            (performance.now() - lease.acquiredAtMs) / 1000;
          if (
            elapsedSeconds >=
            this._leaseTtlSeconds - this._leaseHeadroomSeconds
          ) {
            logger.warn(
              `Lease headroom exhausted before OAuth call for ${accountId}; retrying`
            );
          } else {
            const newCredentials = await doOAuthRefresh(fresh.credentials);
            const committed =
              await this._configStore.commitRefreshedCredentials({
                id: accountId,
                expectedTokenVersion: freshVersion,
                fencingToken: lease.fencingToken,
                newCredentials
              });

            if (committed) {
              const updated: GPhotosConfig = {
                ...fresh,
                credentials: newCredentials,
                tokenVersion: freshVersion + 1,
                lastFencingToken: lease.fencingToken,
                authStatus: 'ACTIVE'
              };
              this.setCachedActive(accountId, updated);
              trace
                .getActiveSpan()
                ?.setAttribute(
                  'photos_drive.token_refresh.new_version',
                  freshVersion + 1
                );
              return updated;
            }

            // Fenced out by a newer holder after a pause; adopt DB winner.
            const winner =
              await this._configStore.getGPhotosConfigById(accountId);
            if (winner.authStatus === 'REAUTH_REQUIRED') {
              this.setCachedReauth(accountId, winner);
              throw new ReauthRequiredError(accountId);
            }
            this.setCachedActive(accountId, winner);
            return winner;
          }
        } catch (err) {
          if (isInvalidGrantError(err)) {
            // Conditionally mark REAUTH_REQUIRED only if no newer version was
            // committed (e.g. via rotation or CLI reauthorize) during our call.
            await this._configStore.markGPhotosReauthRequired({
              id: accountId,
              expectedTokenVersion: freshVersion
            });
            const after =
              await this._configStore.getGPhotosConfigById(accountId);
            if (this.isFreshAndActive(after, freshVersion)) {
              this.setCachedActive(accountId, after);
              return after;
            }
            this.setCachedReauth(accountId, after);
            trace.getActiveSpan()?.setStatus({
              code: SpanStatusCode.ERROR,
              message: 'Google Photos refresh token invalid_grant'
            });
            throw new ReauthRequiredError(accountId);
          }
          throw err;
        } finally {
          try {
            await this._lockStore.release({
              lockKey,
              owner,
              fencingToken: lease.fencingToken
            });
          } catch (releaseErr) {
            logger.warn(
              { err: releaseErr },
              `Failed to release token refresh lock for ${accountId}`
            );
          }
        }

        // Only reached when lease headroom was exhausted before the OAuth call.
        continue;
      }

      // Another process holds the lock; check if it already committed.
      const polled = await this._configStore.getGPhotosConfigById(accountId);
      if (this.isFreshAndActive(polled, failedVersion)) {
        this.setCachedActive(accountId, polled);
        return polled;
      }
      if (polled.authStatus === 'REAUTH_REQUIRED') {
        this.setCachedReauth(accountId, polled);
        throw new ReauthRequiredError(accountId);
      }

      const jitteredMs = Math.round(pollMs * (0.75 + 0.5 * this._randomFn()));
      await this._sleepFn(jitteredMs);
      pollMs = Math.min(this._waitPollMaxMs, pollMs * 2);
    }

    const finalConfig = await this._configStore.getGPhotosConfigById(accountId);
    if (this.isFreshAndActive(finalConfig, failedVersion)) {
      this.setCachedActive(accountId, finalConfig);
      return finalConfig;
    }
    if (finalConfig.authStatus === 'REAUTH_REQUIRED') {
      this.setCachedReauth(accountId, finalConfig);
      throw new ReauthRequiredError(accountId);
    }

    throw new TokenRefreshTimeoutError(accountId);
  }

  private isFreshAndActive(
    config: GPhotosConfig,
    failedVersion: number
  ): boolean {
    if (
      (config.tokenVersion ?? 0) <= failedVersion ||
      config.authStatus === 'REAUTH_REQUIRED'
    ) {
      return false;
    }
    if (
      config.credentials.expiresAt &&
      config.credentials.expiresAt.getTime() <= Date.now()
    ) {
      return false;
    }
    return true;
  }

  private setCachedActive(accountId: string, config: GPhotosConfig): void {
    this._cached.set(accountId, { config });
  }

  private setCachedReauth(accountId: string, config: GPhotosConfig): void {
    this._cached.set(accountId, {
      config,
      reauthCheckedAtMs: Date.now()
    });
  }
}
