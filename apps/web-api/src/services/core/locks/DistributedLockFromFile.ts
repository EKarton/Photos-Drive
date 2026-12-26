/* eslint-disable security/detect-non-literal-fs-filename */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { performance } from 'perf_hooks';
import {
  DistributedLockInfo,
  DistributedLockLease,
  DistributedLockStore,
  ReleaseLockRequest,
  RenewLockRequest,
  TryAcquireLockRequest
} from './DistributedLockStore';

interface OwnerFileData {
  owner: string;
  fencingToken: number;
  acquiredAt: string;
  expiresAt: string;
  metadata?: Record<string, unknown>;
}

const MISSING_OWNER_GRACE_MS = 1000;

/**
 * Cross-language filesystem implementation of {@code DistributedLockStore}.
 *
 * Uses kernel-atomic `mkdir` lock directories (`<baseFilePath>.<sanitizedKey>.lock`)
 * with an `owner.json` metadata file and a monotonic `.fencing` counter file,
 * matching the Python CLI implementation so Python and Node.js processes coordinate
 * safely on macOS, Linux, and Windows.
 */
export class DistributedLockFromFile implements DistributedLockStore {
  private _baseFilePath: string;
  private _nowFn: () => Date;

  constructor(baseFilePath: string, nowFn: () => Date = () => new Date()) {
    this._baseFilePath = baseFilePath;
    this._nowFn = nowFn;
  }

  private sanitizeKey(lockKey: string): string {
    return lockKey.replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  private getLockDir(lockKey: string): string {
    return `${this._baseFilePath}.${this.sanitizeKey(lockKey)}.lock`;
  }

  private getOwnerFile(lockKey: string): string {
    return path.join(this.getLockDir(lockKey), 'owner.json');
  }

  private getFencingFile(lockKey: string): string {
    return `${this._baseFilePath}.${this.sanitizeKey(lockKey)}.fencing`;
  }

  private async atomicWriteText(
    targetPath: string,
    content: string
  ): Promise<void> {
    const tmpPath = `${targetPath}.tmp.${process.pid}.${randomUUID()}`;
    const handle = await fs.promises.open(tmpPath, 'w');
    try {
      await handle.writeFile(content, 'utf-8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(tmpPath, targetPath);
  }

  private async nextFencingToken(lockKey: string): Promise<number> {
    const fencingFile = this.getFencingFile(lockKey);
    let current = 0;
    try {
      const raw = await fs.promises.readFile(fencingFile, 'utf-8');
      const parsed = Number.parseInt(raw.trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        current = parsed;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }

    const next = current + 1;
    await this.atomicWriteText(fencingFile, String(next));
    return next;
  }

  private async readOwnerData(lockKey: string): Promise<OwnerFileData | null> {
    try {
      const raw = await fs.promises.readFile(
        this.getOwnerFile(lockKey),
        'utf-8'
      );
      return JSON.parse(raw) as OwnerFileData;
    } catch {
      return null;
    }
  }

  private async isStaleLock(
    lockKey: string,
    now: Date,
    ttlSeconds: number
  ): Promise<boolean> {
    const ownerData = await this.readOwnerData(lockKey);
    if (ownerData) {
      const expiresMs = new Date(ownerData.expiresAt).getTime();
      return !Number.isFinite(expiresMs) || expiresMs <= now.getTime();
    }

    try {
      const stat = await fs.promises.stat(this.getLockDir(lockKey));
      const ageMs = now.getTime() - stat.mtimeMs;
      return ageMs > Math.max(MISSING_OWNER_GRACE_MS, ttlSeconds * 1000);
    } catch {
      return false;
    }
  }

  private async removeLockDirAtomically(lockDir: string): Promise<void> {
    const stalePath = `${lockDir}.stale.${randomUUID()}`;
    try {
      await fs.promises.rename(lockDir, stalePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }
    await fs.promises.rm(stalePath, { recursive: true, force: true });
  }

  private async tryMkdir(lockDir: string): Promise<boolean> {
    try {
      await fs.promises.mkdir(lockDir);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        return false;
      }
      throw err;
    }
  }

  async tryAcquire(
    request: TryAcquireLockRequest
  ): Promise<DistributedLockLease | null> {
    const lockDir = this.getLockDir(request.lockKey);
    const now = this._nowFn();
    const acquiredAtMs = performance.now();

    let created = await this.tryMkdir(lockDir);
    if (!created) {
      const stale = await this.isStaleLock(
        request.lockKey,
        now,
        request.ttlSeconds
      );
      if (!stale) {
        return null;
      }
      await this.removeLockDirAtomically(lockDir);
      created = await this.tryMkdir(lockDir);
      if (!created) {
        return null;
      }
    }

    const fencingToken = await this.nextFencingToken(request.lockKey);
    const expiresAt = new Date(now.getTime() + request.ttlSeconds * 1000);
    const ownerData: OwnerFileData = {
      owner: request.owner,
      fencingToken,
      acquiredAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      ...(request.metadata ? { metadata: request.metadata } : {})
    };
    await this.atomicWriteText(
      this.getOwnerFile(request.lockKey),
      JSON.stringify(ownerData)
    );

    return {
      lockKey: request.lockKey,
      owner: request.owner,
      fencingToken,
      acquiredAtMs,
      expiresAt,
      ...(request.metadata ? { metadata: request.metadata } : {})
    };
  }

  async renew(request: RenewLockRequest): Promise<boolean> {
    const now = this._nowFn();
    const ownerData = await this.readOwnerData(request.lockKey);
    const expiresMs = ownerData
      ? new Date(ownerData.expiresAt).getTime()
      : Number.NaN;
    if (
      !ownerData ||
      ownerData.owner !== request.owner ||
      ownerData.fencingToken !== request.fencingToken ||
      !Number.isFinite(expiresMs) ||
      expiresMs <= now.getTime()
    ) {
      return false;
    }

    const updated: OwnerFileData = {
      ...ownerData,
      expiresAt: new Date(
        now.getTime() + request.ttlSeconds * 1000
      ).toISOString()
    };
    await this.atomicWriteText(
      this.getOwnerFile(request.lockKey),
      JSON.stringify(updated)
    );
    return true;
  }

  async release(request: ReleaseLockRequest): Promise<void> {
    const ownerData = await this.readOwnerData(request.lockKey);
    if (
      !ownerData ||
      ownerData.owner !== request.owner ||
      ownerData.fencingToken !== request.fencingToken
    ) {
      return;
    }

    await this.removeLockDirAtomically(this.getLockDir(request.lockKey));
  }

  async getLockInfo(lockKey: string): Promise<DistributedLockInfo | null> {
    const ownerData = await this.readOwnerData(lockKey);
    if (!ownerData) {
      return null;
    }

    return {
      lockKey,
      owner: ownerData.owner,
      fencingToken: ownerData.fencingToken,
      acquiredAt: new Date(ownerData.acquiredAt),
      expiresAt: new Date(ownerData.expiresAt),
      ...(ownerData.metadata ? { metadata: ownerData.metadata } : {})
    };
  }
}
