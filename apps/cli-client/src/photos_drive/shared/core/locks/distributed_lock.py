from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Optional


@dataclass(frozen=True)
class DistributedLockLease:
    """Represents an active distributed lock lease held by a process."""

    lock_key: str
    owner: str
    fencing_token: int
    acquired_at_monotonic: float
    expires_at: datetime
    metadata: Optional[dict[str, Any]] = None


@dataclass(frozen=True)
class DistributedLockInfo:
    """Represents metadata about a lock entry stored in the lock store."""

    lock_key: str
    owner: Optional[str]
    fencing_token: int
    acquired_at: Optional[datetime]
    expires_at: datetime
    metadata: Optional[dict[str, Any]] = None


class DistributedLockStore(ABC):
    """Database-agnostic interface for distributed mutual exclusion with fencing."""

    @abstractmethod
    def try_acquire(
        self,
        lock_key: str,
        owner: str,
        ttl_seconds: int,
        metadata: Optional[dict[str, Any]] = None,
    ) -> Optional[DistributedLockLease]:
        """Attempts to acquire an exclusive lease for lock_key."""

    @abstractmethod
    def renew(
        self,
        lock_key: str,
        owner: str,
        fencing_token: int,
        ttl_seconds: int,
    ) -> bool:
        """Extends the lease expiration if still owned by (owner, fencing_token)."""

    @abstractmethod
    def release(
        self,
        lock_key: str,
        owner: str,
        fencing_token: int,
    ) -> None:
        """Releases the lease if still owned by (owner, fencing_token)."""

    @abstractmethod
    def get_lock_info(self, lock_key: str) -> Optional[DistributedLockInfo]:
        """Returns current lock metadata for diagnostics, or None if never created."""
