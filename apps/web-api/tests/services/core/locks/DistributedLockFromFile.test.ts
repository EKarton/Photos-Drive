/* eslint-disable security/detect-non-literal-fs-filename */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DistributedLockFromFile } from '../../../../src/services/core/locks/DistributedLockFromFile';

describe('DistributedLockFromFile', () => {
  let tempDir: string;
  let baseFilePath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-file-test-'));
    baseFilePath = path.join(tempDir, 'config.ini');
    fs.writeFileSync(baseFilePath, '');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('acquires, blocks contenders, releases, and increments fencingToken monotonically', async () => {
    const lockStore = new DistributedLockFromFile(baseFilePath);

    const lease1 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-1',
      owner: 'owner-1',
      ttlSeconds: 30,
      metadata: { app: 'web-api' }
    });
    expect(lease1).not.toBeNull();
    expect(lease1!.fencingToken).toBe(1);
    expect(lease1!.metadata).toEqual({ app: 'web-api' });

    const info = await lockStore.getLockInfo('token_refresh:acct-1');
    expect(info).not.toBeNull();
    expect(info!.owner).toBe('owner-1');
    expect(info!.fencingToken).toBe(1);
    expect(info!.metadata).toEqual({ app: 'web-api' });

    // Contender fails while lock is active.
    const contender = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-1',
      owner: 'owner-2',
      ttlSeconds: 30
    });
    expect(contender).toBeNull();

    // Wrong owner / wrong fencingToken cannot release.
    await lockStore.release({
      lockKey: 'token_refresh:acct-1',
      owner: 'owner-2',
      fencingToken: 1
    });
    expect(await lockStore.getLockInfo('token_refresh:acct-1')).not.toBeNull();

    // Correct owner releases.
    await lockStore.release({
      lockKey: 'token_refresh:acct-1',
      owner: 'owner-1',
      fencingToken: 1
    });
    expect(await lockStore.getLockInfo('token_refresh:acct-1')).toBeNull();

    // Re-acquiring increments fencingToken to 2.
    const lease2 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-1',
      owner: 'owner-2',
      ttlSeconds: 30
    });
    expect(lease2).not.toBeNull();
    expect(lease2!.fencingToken).toBe(2);
    expect(
      (await lockStore.getLockInfo('token_refresh:acct-1'))!.metadata
    ).toBeUndefined();
  });

  it('recovers stale locks with expired owner.json and with missing owner.json', async () => {
    let currentTime = new Date('2026-12-26T00:00:00.000Z');
    const lockStore = new DistributedLockFromFile(
      baseFilePath,
      () => currentTime
    );

    const lease1 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-stale',
      owner: 'owner-1',
      ttlSeconds: 10
    });
    expect(lease1!.fencingToken).toBe(1);

    // Advance clock past TTL -> stale lock recovered.
    currentTime = new Date('2026-12-26T00:00:20.000Z');
    const lease2 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-stale',
      owner: 'owner-2',
      ttlSeconds: 10
    });
    expect(lease2).not.toBeNull();
    expect(lease2!.fencingToken).toBe(2);

    // Simulate a process crashing immediately after mkdir before writing owner.json.
    await lockStore.release({
      lockKey: 'token_refresh:acct-stale',
      owner: 'owner-2',
      fencingToken: 2
    });
    const lockDir = `${baseFilePath}.token_refresh_acct-stale.lock`;
    fs.mkdirSync(lockDir);
    const oldDate = new Date('2026-12-25T23:00:00.000Z');
    fs.utimesSync(lockDir, oldDate, oldDate);

    const lease3 = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-stale',
      owner: 'owner-3',
      ttlSeconds: 10
    });
    expect(lease3).not.toBeNull();
    expect(lease3!.fencingToken).toBe(3);

    // Fresh lock dir without owner.json is NOT treated as stale.
    await lockStore.release({
      lockKey: 'token_refresh:acct-stale',
      owner: 'owner-3',
      fencingToken: 3
    });
    fs.mkdirSync(lockDir);
    fs.utimesSync(lockDir, currentTime, currentTime);
    const blocked = await lockStore.tryAcquire({
      lockKey: 'token_refresh:acct-stale',
      owner: 'owner-4',
      ttlSeconds: 10
    });
    expect(blocked).toBeNull();
  });

  it('renews active leases and rejects invalid/expired renewals', async () => {
    let currentTime = new Date('2026-12-26T00:00:00.000Z');
    const lockStore = new DistributedLockFromFile(
      baseFilePath,
      () => currentTime
    );

    expect(
      await lockStore.renew({
        lockKey: 'missing',
        owner: 'owner-1',
        fencingToken: 1,
        ttlSeconds: 30
      })
    ).toBe(false);

    const lease = await lockStore.tryAcquire({
      lockKey: 'cli_write',
      owner: 'owner-1',
      ttlSeconds: 10
    });
    expect(lease).not.toBeNull();

    currentTime = new Date('2026-12-26T00:00:05.000Z');
    expect(
      await lockStore.renew({
        lockKey: 'cli_write',
        owner: 'owner-1',
        fencingToken: 1,
        ttlSeconds: 30
      })
    ).toBe(true);

    const info = await lockStore.getLockInfo('cli_write');
    expect(info!.expiresAt).toEqual(new Date('2026-12-26T00:00:35.000Z'));

    // Wrong owner / expired returns false.
    expect(
      await lockStore.renew({
        lockKey: 'cli_write',
        owner: 'wrong',
        fencingToken: 1,
        ttlSeconds: 30
      })
    ).toBe(false);

    currentTime = new Date('2026-12-26T00:01:00.000Z');
    expect(
      await lockStore.renew({
        lockKey: 'cli_write',
        owner: 'owner-1',
        fencingToken: 1,
        ttlSeconds: 30
      })
    ).toBe(false);

    // Corrupted expiresAt in owner.json is rejected by renew and treated as stale.
    const ownerFile = `${baseFilePath}.cli_write.lock/owner.json`;
    fs.writeFileSync(
      ownerFile,
      JSON.stringify({
        owner: 'owner-1',
        fencingToken: 1,
        acquiredAt: '2026-12-26T00:00:00.000Z',
        expiresAt: 'not-a-date'
      })
    );
    expect(
      await lockStore.renew({
        lockKey: 'cli_write',
        owner: 'owner-1',
        fencingToken: 1,
        ttlSeconds: 30
      })
    ).toBe(false);
    const recovered = await lockStore.tryAcquire({
      lockKey: 'cli_write',
      owner: 'owner-2',
      ttlSeconds: 30
    });
    expect(recovered).not.toBeNull();
    expect(recovered!.fencingToken).toBe(2);
  });

  it('handles edge cases in stale removal, invalid fencing file, and unexpected fs errors', async () => {
    let currentTime = new Date('2026-12-26T00:00:00.000Z');
    const lockStore = new DistributedLockFromFile(
      baseFilePath,
      () => currentTime
    );

    // Non-numeric fencing file safely starts from 1.
    fs.writeFileSync(`${baseFilePath}.edge_key.fencing`, 'not-a-number');
    const lease = await lockStore.tryAcquire({
      lockKey: 'edge_key',
      owner: 'owner-1',
      ttlSeconds: 5
    });
    expect(lease!.fencingToken).toBe(1);

    // Concurrent race where stale lock disappears before rename & another acquires before retry mkdir.
    currentTime = new Date('2026-12-26T00:01:00.000Z');
    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const eexist = Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
    const renameSpy = jest
      .spyOn(fs.promises, 'rename')
      .mockRejectedValueOnce(enoent);
    const mkdirSpy = jest
      .spyOn(fs.promises, 'mkdir')
      .mockRejectedValueOnce(eexist)
      .mockRejectedValueOnce(eexist);
    expect(
      await lockStore.tryAcquire({
        lockKey: 'edge_key',
        owner: 'owner-2',
        ttlSeconds: 5
      })
    ).toBeNull();
    renameSpy.mockRestore();
    mkdirSpy.mockRestore();

    // Missing lockDir during stat returns false (not stale -> null).
    const statSpy = jest
      .spyOn(fs.promises, 'stat')
      .mockRejectedValueOnce(enoent);
    const readFileSpy = jest
      .spyOn(fs.promises, 'readFile')
      .mockRejectedValueOnce(enoent);
    const mkdirSpy2 = jest
      .spyOn(fs.promises, 'mkdir')
      .mockRejectedValueOnce(eexist);
    expect(
      await lockStore.tryAcquire({
        lockKey: 'edge_key',
        owner: 'owner-3',
        ttlSeconds: 5
      })
    ).toBeNull();
    statSpy.mockRestore();
    readFileSpy.mockRestore();
    mkdirSpy2.mockRestore();

    // Unexpected errors from mkdir, readFile (fencing), and rename are rethrown.
    const eacces = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'mkdir').mockRejectedValueOnce(eacces);
    await expect(
      lockStore.tryAcquire({ lockKey: 'err', owner: 'o', ttlSeconds: 5 })
    ).rejects.toThrow('EACCES');

    const lockDirForErr = `${baseFilePath}.err_fencing.lock`;
    jest.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(eacces);
    await expect(
      lockStore.tryAcquire({
        lockKey: 'err_fencing',
        owner: 'o',
        ttlSeconds: 5
      })
    ).rejects.toThrow('EACCES');
    fs.rmSync(lockDirForErr, { recursive: true, force: true });

    jest.spyOn(fs.promises, 'rename').mockRejectedValueOnce(eacces);
    await expect(
      lockStore.release({
        lockKey: 'edge_key',
        owner: 'owner-1',
        fencingToken: 1
      })
    ).rejects.toThrow('EACCES');
  });
});
