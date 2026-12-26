import { performance } from 'perf_hooks';
import { MongoClient } from 'mongodb';
import {
  DatabaseCollections,
  DatabaseName
} from '../config/ConfigStoreFromMongoDb';
import {
  DistributedLockInfo,
  DistributedLockLease,
  DistributedLockStore,
  ReleaseLockRequest,
  RenewLockRequest,
  TryAcquireLockRequest
} from './DistributedLockStore';

interface LockDocument {
  _id: string;
  owner: string | null;
  fencing_token: number;
  acquired_at: Date | null;
  expires_at: Date;
  metadata?: Record<string, unknown> | null;
}

const DUPLICATE_KEY_ERROR_CODE = 11000;

/**
 * MongoDB implementation of {@code DistributedLockStore}.
 *
 * Uses single-document atomic operations and MongoDB server time (`hello.localTime`),
 * requiring no replica set or multi-document transactions (works on standalone mongod
 * and MongoDB Atlas M0). Lock documents are never deleted on release so `fencing_token`
 * remains strictly monotonically increasing forever.
 */
export class DistributedLockFromMongoDb implements DistributedLockStore {
  private _client: MongoClient;

  constructor(client: MongoClient) {
    this._client = client;
  }

  private getCollection() {
    return this._client
      .db(DatabaseName)
      .collection<LockDocument>(DatabaseCollections.DISTRIBUTED_LOCKS);
  }

  private async getServerNow(): Promise<Date> {
    const result = await this._client.db(DatabaseName).command({ hello: 1 });
    return result.localTime instanceof Date ? result.localTime : new Date();
  }

  async tryAcquire(
    request: TryAcquireLockRequest
  ): Promise<DistributedLockLease | null> {
    const collection = this.getCollection();
    const serverNow = await this.getServerNow();
    const expiresAt = new Date(serverNow.getTime() + request.ttlSeconds * 1000);
    const acquiredAtMs = performance.now();

    // Steady-state path: atomically claim an existing expired/released lock doc.
    const updated = await collection.findOneAndUpdate(
      {
        _id: request.lockKey,
        expires_at: { $lte: serverNow }
      },
      {
        $set: {
          owner: request.owner,
          acquired_at: serverNow,
          expires_at: expiresAt,
          metadata: request.metadata ?? null
        },
        $inc: { fencing_token: 1 }
      },
      {
        returnDocument: 'after',
        upsert: false
      }
    );

    if (updated) {
      return {
        lockKey: request.lockKey,
        owner: request.owner,
        fencingToken: updated.fencing_token,
        acquiredAtMs,
        expiresAt: updated.expires_at,
        ...(request.metadata ? { metadata: request.metadata } : {})
      };
    }

    // First-time creation path: unique _id index ensures strictly one winner.
    try {
      await collection.insertOne({
        _id: request.lockKey,
        owner: request.owner,
        fencing_token: 1,
        acquired_at: serverNow,
        expires_at: expiresAt,
        metadata: request.metadata ?? null
      });

      return {
        lockKey: request.lockKey,
        owner: request.owner,
        fencingToken: 1,
        acquiredAtMs,
        expiresAt,
        ...(request.metadata ? { metadata: request.metadata } : {})
      };
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: unknown }).code === DUPLICATE_KEY_ERROR_CODE
      ) {
        return null;
      }
      throw err;
    }
  }

  async renew(request: RenewLockRequest): Promise<boolean> {
    const collection = this.getCollection();
    const serverNow = await this.getServerNow();
    const newExpiresAt = new Date(
      serverNow.getTime() + request.ttlSeconds * 1000
    );

    const result = await collection.updateOne(
      {
        _id: request.lockKey,
        owner: request.owner,
        fencing_token: request.fencingToken,
        expires_at: { $gt: serverNow }
      },
      {
        $set: {
          expires_at: newExpiresAt
        }
      }
    );

    return result.modifiedCount === 1;
  }

  async release(request: ReleaseLockRequest): Promise<void> {
    const collection = this.getCollection();
    await collection.updateOne(
      {
        _id: request.lockKey,
        owner: request.owner,
        fencing_token: request.fencingToken
      },
      {
        $set: {
          owner: null,
          expires_at: new Date(0)
        }
      }
    );
  }

  async getLockInfo(lockKey: string): Promise<DistributedLockInfo | null> {
    const doc = await this.getCollection().findOne({ _id: lockKey });
    if (!doc) {
      return null;
    }

    return {
      lockKey: doc._id,
      owner: doc.owner,
      fencingToken: doc.fencing_token,
      acquiredAt: doc.acquired_at,
      expiresAt: doc.expires_at,
      ...(doc.metadata ? { metadata: doc.metadata } : {})
    };
  }
}
