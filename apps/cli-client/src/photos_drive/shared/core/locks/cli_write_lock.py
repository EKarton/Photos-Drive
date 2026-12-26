from contextlib import contextmanager
from dataclasses import dataclass
import logging
import os
import socket
import threading
import time
from typing import Callable, Iterator, Optional
import uuid

from photos_drive.shared.core.locks.distributed_lock import (
    DistributedLockInfo,
    DistributedLockLease,
    DistributedLockStore,
)

logger = logging.getLogger(__name__)

CLI_WRITE_LOCK_KEY = "cli_write"
DEFAULT_CLI_WRITE_TTL_SECONDS = 60
DEFAULT_CLI_WRITE_HEARTBEAT_SECONDS = 20.0
DEFAULT_CLI_WRITE_POLL_SECONDS = 2.0


class CliWriteLockLostError(RuntimeError):
    """Raised when a running CLI command loses its cli_write distributed lock lease."""

    def __init__(self, command_name: str, fencing_token: int):
        self.command_name = command_name
        self.fencing_token = fencing_token
        super().__init__(
            f"Lost CLI write lock (fencing_token={fencing_token}) while running "
            f"'{command_name}'. Another CLI process may have taken over after a "
            "lease renewal failure."
        )


@dataclass(frozen=True)
class CliWriteLockHandle:
    """Handle yielded by acquire_cli_write_lock."""

    lease: DistributedLockLease
    lock_lost_event: threading.Event
    command_name: str

    def ensure_still_held(self) -> None:
        """Raises CliWriteLockLostError if heartbeat renewal lost the lease."""
        if self.lock_lost_event.is_set():
            raise CliWriteLockLostError(self.command_name, self.lease.fencing_token)


def _format_holder_description(lock_info: Optional[DistributedLockInfo]) -> str:
    if lock_info is None:
        return "another CLI command"
    metadata = lock_info.metadata or {}
    cmd = metadata.get("command")
    pid = metadata.get("pid")
    host = metadata.get("host")
    if cmd and pid and host:
        return f"'{cmd}', pid={pid} on {host}"
    if cmd:
        return f"'{cmd}'"
    if lock_info.owner:
        return lock_info.owner
    return "another CLI command"


@contextmanager
def acquire_cli_write_lock(
    lock_store: DistributedLockStore,
    command_name: str,
    owner: Optional[str] = None,
    ttl_seconds: int = DEFAULT_CLI_WRITE_TTL_SECONDS,
    heartbeat_seconds: float = DEFAULT_CLI_WRITE_HEARTBEAT_SECONDS,
    poll_seconds: float = DEFAULT_CLI_WRITE_POLL_SECONDS,
    sleep_fn: Callable[[float], None] = time.sleep,
    notify_waiting: Optional[Callable[[str], None]] = print,
) -> Iterator[CliWriteLockHandle]:
    """
    Blocks until the global `cli_write` lock is acquired, keeps the lease alive
    via a daemon heartbeat thread, and releases it cleanly on exit or Ctrl+C.

    Used by mutating CLI commands (`sync`, `add`, `delete`, `clean`, `teardown`)
    so accidental duplicate runs serialize cleanly instead of racing.
    """
    host = socket.gethostname()
    pid = os.getpid()
    owner_id = owner or f"cli:{host}:{pid}:{uuid.uuid4()}"
    metadata = {
        "command": command_name,
        "host": host,
        "pid": pid,
    }

    notified_waiting = False
    while True:
        lease = lock_store.try_acquire(
            lock_key=CLI_WRITE_LOCK_KEY,
            owner=owner_id,
            ttl_seconds=ttl_seconds,
            metadata=metadata,
        )
        if lease is not None:
            break

        if not notified_waiting:
            holder_info = lock_store.get_lock_info(CLI_WRITE_LOCK_KEY)
            holder_desc = _format_holder_description(holder_info)
            waiting_msg = (
                f"Another CLI command ({holder_desc}) is currently running. "
                "Waiting for it to finish... (Press Ctrl+C to cancel)"
            )
            logger.info(waiting_msg)
            if notify_waiting is not None:
                notify_waiting(waiting_msg)
            notified_waiting = True

        sleep_fn(poll_seconds)

    stop_event = threading.Event()
    lock_lost_event = threading.Event()

    def _heartbeat_loop() -> None:
        while not stop_event.wait(timeout=heartbeat_seconds):
            try:
                renewed = lock_store.renew(
                    lock_key=CLI_WRITE_LOCK_KEY,
                    owner=owner_id,
                    fencing_token=lease.fencing_token,
                    ttl_seconds=ttl_seconds,
                )
            except Exception as exc:
                logger.warning(
                    "Transient error renewing CLI write lock for '%s': %s",
                    command_name,
                    exc,
                )
                continue

            if not renewed:
                logger.error(
                    "Lost CLI write lock (fencing_token=%d) for command '%s'",
                    lease.fencing_token,
                    command_name,
                )
                lock_lost_event.set()
                return

    heartbeat_thread = threading.Thread(
        target=_heartbeat_loop,
        name=f"cli-write-lock-heartbeat-{command_name}",
        daemon=True,
    )
    heartbeat_thread.start()

    handle = CliWriteLockHandle(
        lease=lease,
        lock_lost_event=lock_lost_event,
        command_name=command_name,
    )
    try:
        yield handle
    finally:
        stop_event.set()
        heartbeat_thread.join(timeout=2.0)
        try:
            lock_store.release(
                lock_key=CLI_WRITE_LOCK_KEY,
                owner=owner_id,
                fencing_token=lease.fencing_token,
            )
        except Exception as exc:
            logger.warning(
                "Failed to release CLI write lock for '%s': %s",
                command_name,
                exc,
            )
