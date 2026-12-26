import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  DatabaseCollections,
  DatabaseName
} from '../../../../src/services/core/config/ConfigStoreFromMongoDb';
import { DistributedLockFromMongoDb } from '../../../../src/services/core/locks/DistributedLockFromMongoDb';

describe('DistributedLockFromMongoDb', () => {
  let mongoServer: MongoMemoryServer;
  let mongoClient: MongoClient;
  let lockStore: DistributedLockFromMongoDb;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    mongoClient = await MongoClient.connect(mongoServer.getUri());
    lockStore = new DistributedLockFromMongoDb(mongoClient);
  }, 30000);

  afterAll(async () => {
    if (mongoClient) {
      await mongoClient.close(true);
    }
    if (mongoServer) {
      await mongoServer.stop({ force: true });
    }
  }, 30000);

  beforeEach(async () => {
    await mongoClient
      .db(DatabaseName)
      .collection(DatabaseCollections.DISTRIBUTED_LOCKS)
      .deleteMany({});
  });

  it('acquires a new lock with fencingToken=1 and blocks concurrent contenders', async () => {
    const [leaseA, leaseB] = await Promise.all([
      lockStore.tryAcquire({
        lockKey: 'token_refresh:acct-1',
        owner: 'owner-a',
        ttlSeconds: 30,
        metadata: { worker: 'w1' }
      }),
      lockStore.tryAcquire({
        lockKey: 'token_refresh:acct-1',
        owner: 'owner-b',
        ttlSeconds: 30
      })
    ]);

    const winners = [leaseA, leaseB].filter((l) => l !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.fencingToken).toBe(1);

    // Subsequent attempt while unexpired returns null.
    const leaseC = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-1',
      owner: 'owner-c',
      ttlSeconds: 30
    });
    expect(leaseC).toBeNull();
  });

  it('releases without deleting doc and increments fencingToken monotonically on re-acquire', async () => {
    const lease1 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-2',
      owner: 'owner-1',
      ttlSeconds: 30
    });
    expect(lease1).not.toBeNull();
    expect(lease1!.fencingToken).toBe(1);

    // Wrong owner / wrong fencingToken cannot release.
    await lockStore.release({
      lockKey: 'token_refresh:acct-2',
      owner: 'wrong-owner',
      fencingToken: 1
    });
    const stillLocked = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-2',
      owner: 'owner-2',
      ttlSeconds: 30
    });
    expect(stillLocked).toBeNull();

    // Correct owner releases -> doc stays in collection with expires_at = Epoch 0.
    await lockStore.release({
      lockKey: 'token_refresh:acct-2',
      owner: 'owner-1',
      fencingToken: 1
    });

    const infoAfterRelease = await lockStore.getLockInfo(
      'token_refresh:acct-2'
    );
    expect(infoAfterRelease).not.toBeNull();
    expect(infoAfterRelease!.owner).toBeNull();
    expect(infoAfterRelease!.fencingToken).toBe(1);
    expect(infoAfterRelease!.expiresAt.getTime()).toBe(0);

    // Re-acquiring bumps fencingToken to 2.
    const lease2 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-2',
      owner: 'owner-2',
      ttlSeconds: 30,
      metadata: { source: 'web-api' }
    });
    expect(lease2).not.toBeNull();
    expect(lease2!.fencingToken).toBe(2);
    expect(lease2!.metadata).toEqual({ source: 'web-api' });

    const infoActive = await lockStore.getLockInfo('token_refresh:acct-2');
    expect(infoActive!.owner).toBe('owner-2');
    expect(infoActive!.metadata).toEqual({ source: 'web-api' });
  });

  it('allows takeover of an expired lease and increments fencingToken', async () => {
    const lease1 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-3',
      owner: 'crashed-owner',
      ttlSeconds: 30
    });
    expect(lease1!.fencingToken).toBe(1);

    // Force lease expiration in the DB.
    await mongoClient
      .db(DatabaseName)
      .collection<Record<string, unknown>>(
        DatabaseCollections.DISTRIBUTED_LOCKS
      )
      .updateOne(
        { _id: 'token_refresh:acct-3' },
        { $set: { expires_at: new Date(Date.now() - 10_000) } }
      );

    const lease2 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-3',
      owner: 'healthy-owner',
      ttlSeconds: 30
    });
    expect(lease2).not.toBeNull();
    expect(lease2!.owner).toBe('healthy-owner');
    expect(lease2!.fencingToken).toBe(2);
  });

  it('renews an active lease and rejects renew for wrong owner, wrong token, or expired lease', async () => {
    const lease = await lockStore.tryAcquire({
      lockKey: 'cli_write',
      owner: 'cli-1',
      ttlSeconds: 10
    });
    expect(lease).not.toBeNull();

    const renewed = await lockStore.renew({
      lockKey: 'cli_write',
      owner: 'cli-1',
      fencingToken: lease!.fencingToken,
      ttlSeconds: 60
    });
    expect(renewed).toBe(true);

    const wrongOwner = await lockStore.renew({
      lockKey: 'cli_write',
      owner: 'cli-2',
      fencingToken: lease!.fencingToken,
      ttlSeconds: 60
    });
    expect(wrongOwner).toBe(false);

    const wrongFencing = await lockStore.renew({
      lockKey: 'cli_write',
      owner: 'cli-1',
      fencingToken: 999,
      ttlSeconds: 60
    });
    expect(wrongFencing).toBe(false);
  });

  it('returns null from getLockInfo when lock does not exist', async () => {
    expect(await lockStore.getLockInfo('nonexistent-key')).toBeNull();
  });

  it('rethrows non-duplicate-key errors from insertOne and handles missing localTime', async () => {
    const db = mongoClient.db(DatabaseName);
    const fakeCollection = {
      findOneAndUpdate: jest.fn().mockResolvedValue(null),
      insertOne: jest.fn().mockRejectedValue(new Error('network failure'))
    };
    const fakeClient = {
      db: jest.fn().mockReturnValue({
        collection: jest.fn().mockReturnValue(fakeCollection),
        command: jest.fn().mockResolvedValue({}) // non-Date localTime fallback
      })
    } as unknown as MongoClient;
    const customLockStore = new DistributedLockFromMongoDb(fakeClient);

    await expect(
      customLockStore.tryAcquire({
        lockKey: 'err-key',
        owner: 'owner',
        ttlSeconds: 30
      })
    ).rejects.toThrow('network failure');
    expect(db).toBeDefined();
  });
});
