from datetime import datetime, timedelta, timezone
import threading
import time
from typing import Any, Callable, Dict, Optional

from typing_extensions import override

from photos_drive.shared.core.locks.distributed_lock import (
    DistributedLockInfo,
    DistributedLockLease,
    DistributedLockStore,
)

EPOCH_ZERO_UTC = datetime(1970, 1, 1, tzinfo=timezone.utc)


class InMemoryDistributedLockStore(DistributedLockStore):
    """Thread-safe in-memory DistributedLockStore for unit and concurrency tests."""

    def __init__(self, now_fn: Optional[Callable[[], datetime]] = None):
        self._lock = threading.Lock()
        self._locks: Dict[str, DistributedLockInfo] = {}
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))

    @override
    def try_acquire(
        self,
        lock_key: str,
        owner: str,
        ttl_seconds: int,
        metadata: Optional[dict[str, Any]] = None,
    ) -> Optional[DistributedLockLease]:
        with self._lock:
            now = self._now_fn()
            existing = self._locks.get(lock_key)
            if existing is not None and existing.expires_at > now:
                return None

            next_fencing = (existing.fencing_token + 1) if existing else 1
            expires_at = now + timedelta(seconds=ttl_seconds)
            info = DistributedLockInfo(
                lock_key=lock_key,
                owner=owner,
                fencing_token=next_fencing,
                acquired_at=now,
                expires_at=expires_at,
                metadata=metadata,
            )
            self._locks[lock_key] = info
            return DistributedLockLease(
                lock_key=lock_key,
                owner=owner,
                fencing_token=next_fencing,
                acquired_at_monotonic=time.monotonic(),
                expires_at=expires_at,
                metadata=metadata,
            )

    @override
    def renew(
        self,
        lock_key: str,
        owner: str,
        fencing_token: int,
        ttl_seconds: int,
    ) -> bool:
        with self._lock:
            now = self._now_fn()
            existing = self._locks.get(lock_key)
            if (
                existing is None
                or existing.owner != owner
                or existing.fencing_token != fencing_token
                or existing.expires_at <= now
            ):
                return False

            self._locks[lock_key] = DistributedLockInfo(
                lock_key=lock_key,
                owner=owner,
                fencing_token=fencing_token,
                acquired_at=existing.acquired_at,
                expires_at=now + timedelta(seconds=ttl_seconds),
                metadata=existing.metadata,
            )
            return True

    @override
    def release(
        self,
        lock_key: str,
        owner: str,
        fencing_token: int,
    ) -> None:
        with self._lock:
            existing = self._locks.get(lock_key)
            if (
                existing is None
                or existing.owner != owner
                or existing.fencing_token != fencing_token
            ):
                return

            self._locks[lock_key] = DistributedLockInfo(
                lock_key=lock_key,
                owner=None,
                fencing_token=existing.fencing_token,
                acquired_at=existing.acquired_at,
                expires_at=EPOCH_ZERO_UTC,
                metadata=existing.metadata,
            )

    @override
    def get_lock_info(self, lock_key: str) -> Optional[DistributedLockInfo]:
        with self._lock:
            return self._locks.get(lock_key)
