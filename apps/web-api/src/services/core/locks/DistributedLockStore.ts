/** Represents an active distributed lock lease held by a process. */
export type DistributedLockLease = {
  /** The logical key identifying the locked resource. */
  lockKey: string;

  /** Unique identifier for this lock acquisition attempt. */
  owner: string;

  /** Monotonically increasing fencing token issued by the lock store. */
  fencingToken: number;

  /** Local monotonic timestamp (ms) when the lease was acquired. */
  acquiredAtMs: number;

  /** Expiration timestamp (UTC) of this lease. */
  expiresAt: Date;

  /** Optional diagnostic metadata about the current holder. */
  metadata?: Record<string, unknown>;
};

/** Represents metadata about a lock entry stored in the lock store. */
export type DistributedLockInfo = {
  /** The logical key identifying the locked resource. */
  lockKey: string;

  /** Identifier of the current holder, or null when released. */
  owner: string | null;

  /** Highest fencing token issued for this lock key. */
  fencingToken: number;

  /** Timestamp (UTC) when the lock was last acquired, or null. */
  acquiredAt: Date | null;

  /** Expiration timestamp (UTC); Epoch 0 indicates explicitly released. */
  expiresAt: Date;

  /** Optional diagnostic metadata about the holder. */
  metadata?: Record<string, unknown>;
};

/** Request parameters to attempt acquiring a distributed lock. */
export type TryAcquireLockRequest = {
  lockKey: string;
  owner: string;
  ttlSeconds: number;
  metadata?: Record<string, unknown>;
};

/** Request parameters to extend an active lock lease. */
export type RenewLockRequest = {
  lockKey: string;
  owner: string;
  fencingToken: number;
  ttlSeconds: number;
};

/** Request parameters to release an active lock lease. */
export type ReleaseLockRequest = {
  lockKey: string;
  owner: string;
  fencingToken: number;
};

/** Database-agnostic interface for distributed mutual exclusion with fencing tokens. */
export interface DistributedLockStore {
  /**
   * Attempts to acquire an exclusive lease for the given lockKey.
   * Returns a lease if acquired, or null if another unexpired holder owns it.
   */
  tryAcquire(
    request: TryAcquireLockRequest
  ): Promise<DistributedLockLease | null>;

  /**
   * Extends the expiration of an active lease if still owned by (owner, fencingToken).
   * Returns true if renewed, or false if the lease was lost or expired.
   */
  renew(request: RenewLockRequest): Promise<boolean>;

  /**
   * Releases an active lease if still owned by (owner, fencingToken).
   */
  release(request: ReleaseLockRequest): Promise<void>;

  /**
   * Returns current lock metadata for diagnostics, or null if never created.
   */
  getLockInfo(lockKey: string): Promise<DistributedLockInfo | null>;
}
