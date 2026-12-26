from datetime import datetime, timedelta, timezone
import json
import os
import re
import shutil
import time
from typing import Any, Callable, Optional
import uuid

from typing_extensions import override

from photos_drive.shared.core.locks.distributed_lock import (
    DistributedLockInfo,
    DistributedLockLease,
    DistributedLockStore,
)

MISSING_OWNER_GRACE_SECONDS = 1.0


def _parse_iso_utc(raw: str) -> datetime:
    normalized = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _format_iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


class DistributedLockFromFile(DistributedLockStore):
    """
    Cross-language filesystem implementation of DistributedLockStore.

    Uses kernel-atomic mkdir lock directories (<base_file_path>.<sanitized_key>.lock)
    with an owner.json metadata file and a monotonic .fencing counter file, matching
    Web API's DistributedLockFromFile so Python and Node.js processes coordinate safely.
    """

    def __init__(
        self,
        base_file_path: str,
        now_fn: Optional[Callable[[], datetime]] = None,
    ):
        self._base_file_path = base_file_path
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))

    def _sanitize_key(self, lock_key: str) -> str:
        return re.sub(r"[^a-zA-Z0-9._-]", "_", lock_key)

    def _lock_dir(self, lock_key: str) -> str:
        return f"{self._base_file_path}.{self._sanitize_key(lock_key)}.lock"

    def _owner_file(self, lock_key: str) -> str:
        return os.path.join(self._lock_dir(lock_key), "owner.json")

    def _fencing_file(self, lock_key: str) -> str:
        return f"{self._base_file_path}.{self._sanitize_key(lock_key)}.fencing"

    def _atomic_write_text(self, target_path: str, content: str) -> None:
        tmp_path = f"{target_path}.tmp.{os.getpid()}.{uuid.uuid4()}"
        with open(tmp_path, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, target_path)

    def _next_fencing_token(self, lock_key: str) -> int:
        fencing_file = self._fencing_file(lock_key)
        current = 0
        try:
            with open(fencing_file, "r", encoding="utf-8") as f:
                parsed = int(f.read().strip())
                if parsed > 0:
                    current = parsed
        except (FileNotFoundError, ValueError):
            pass

        next_token = current + 1
        self._atomic_write_text(fencing_file, str(next_token))
        return next_token

    def _read_owner_data(self, lock_key: str) -> Optional[dict[str, Any]]:
        try:
            with open(self._owner_file(lock_key), "r", encoding="utf-8") as f:
                return json.load(f)
        except (json.JSONDecodeError, OSError):
            return None

    def _is_stale_lock(self, lock_key: str, now: datetime, ttl_seconds: int) -> bool:
        owner_data = self._read_owner_data(lock_key)
        if owner_data is not None and "expiresAt" in owner_data:
            try:
                return _parse_iso_utc(str(owner_data["expiresAt"])) <= now
            except ValueError:
                return True

        try:
            stat = os.stat(self._lock_dir(lock_key))
            age_seconds = now.timestamp() - stat.st_mtime
            return age_seconds > max(MISSING_OWNER_GRACE_SECONDS, float(ttl_seconds))
        except FileNotFoundError:
            return False

    def _remove_lock_dir_atomically(self, lock_dir: str) -> None:
        stale_path = f"{lock_dir}.stale.{uuid.uuid4()}"
        try:
            os.rename(lock_dir, stale_path)
        except FileNotFoundError:
            return
        shutil.rmtree(stale_path, ignore_errors=True)

    def _try_mkdir(self, lock_dir: str) -> bool:
        try:
            os.mkdir(lock_dir)
            return True
        except FileExistsError:
            return False

    @override
    def try_acquire(
        self,
        lock_key: str,
        owner: str,
        ttl_seconds: int,
        metadata: Optional[dict[str, Any]] = None,
    ) -> Optional[DistributedLockLease]:
        lock_dir = self._lock_dir(lock_key)
        now = self._now_fn()
        acquired_at_monotonic = time.monotonic()

        created = self._try_mkdir(lock_dir)
        if not created:
            if not self._is_stale_lock(lock_key, now, ttl_seconds):
                return None
            self._remove_lock_dir_atomically(lock_dir)
            created = self._try_mkdir(lock_dir)
            if not created:
                return None

        fencing_token = self._next_fencing_token(lock_key)
        expires_at = now + timedelta(seconds=ttl_seconds)
        owner_data: dict[str, Any] = {
            "owner": owner,
            "fencingToken": fencing_token,
            "acquiredAt": _format_iso_utc(now),
            "expiresAt": _format_iso_utc(expires_at),
        }
        if metadata is not None:
            owner_data["metadata"] = metadata

        self._atomic_write_text(self._owner_file(lock_key), json.dumps(owner_data))

        return DistributedLockLease(
            lock_key=lock_key,
            owner=owner,
            fencing_token=fencing_token,
            acquired_at_monotonic=acquired_at_monotonic,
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
        now = self._now_fn()
        owner_data = self._read_owner_data(lock_key)
        if (
            owner_data is None
            or owner_data.get("owner") != owner
            or owner_data.get("fencingToken") != fencing_token
        ):
            return False

        try:
            if _parse_iso_utc(str(owner_data["expiresAt"])) <= now:
                return False
        except (KeyError, ValueError):
            return False

        updated = dict(owner_data)
        updated["expiresAt"] = _format_iso_utc(now + timedelta(seconds=ttl_seconds))
        self._atomic_write_text(self._owner_file(lock_key), json.dumps(updated))
        return True

    @override
    def release(
        self,
        lock_key: str,
        owner: str,
        fencing_token: int,
    ) -> None:
        owner_data = self._read_owner_data(lock_key)
        if (
            owner_data is None
            or owner_data.get("owner") != owner
            or owner_data.get("fencingToken") != fencing_token
        ):
            return

        self._remove_lock_dir_atomically(self._lock_dir(lock_key))

    @override
    def get_lock_info(self, lock_key: str) -> Optional[DistributedLockInfo]:
        owner_data = self._read_owner_data(lock_key)
        if owner_data is None:
            return None

        return DistributedLockInfo(
            lock_key=lock_key,
            owner=owner_data.get("owner"),
            fencing_token=int(owner_data["fencingToken"]),
            acquired_at=_parse_iso_utc(str(owner_data["acquiredAt"])),
            expires_at=_parse_iso_utc(str(owner_data["expiresAt"])),
            metadata=owner_data.get("metadata"),
        )
