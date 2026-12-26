from datetime import datetime, timedelta, timezone
import threading
import time
import unittest
from unittest.mock import MagicMock

from photos_drive.shared.core.locks.cli_write_lock import (
    CLI_WRITE_LOCK_KEY,
    CliWriteLockLostError,
    acquire_cli_write_lock,
)
from photos_drive.shared.core.locks.inmemory_distributed_lock import (
    InMemoryDistributedLockStore,
)


class TestCliWriteLock(unittest.TestCase):
    def test_second_caller_blocks_until_first_finishes_and_prints_waiting_message(self):
        lock_store = InMemoryDistributedLockStore()
        events: list[str] = []
        waiting_messages: list[str] = []
        first_acquired = threading.Event()
        release_first = threading.Event()

        def first_runner():
            with acquire_cli_write_lock(
                lock_store,
                command_name="sync",
                ttl_seconds=30,
                heartbeat_seconds=10.0,
                poll_seconds=0.02,
                notify_waiting=waiting_messages.append,
            ) as handle:
                events.append(f"first_start:{handle.lease.fencing_token}")
                first_acquired.set()
                release_first.wait(timeout=5.0)
                events.append("first_end")

        def second_runner():
            first_acquired.wait(timeout=5.0)
            with acquire_cli_write_lock(
                lock_store,
                command_name="add",
                ttl_seconds=30,
                heartbeat_seconds=10.0,
                poll_seconds=0.02,
                notify_waiting=waiting_messages.append,
            ) as handle:
                events.append(f"second_start:{handle.lease.fencing_token}")

        t1 = threading.Thread(target=first_runner)
        t2 = threading.Thread(target=second_runner)
        t1.start()
        t2.start()

        # Give second thread enough time to attempt acquisition and log waiting message.
        deadline = time.monotonic() + 3.0
        while not waiting_messages and time.monotonic() < deadline:
            time.sleep(0.01)

        self.assertEqual(len(waiting_messages), 1)
        self.assertIn("'sync'", waiting_messages[0])
        self.assertIn("Waiting for it to finish", waiting_messages[0])
        self.assertEqual(events, ["first_start:1"])

        # Let first command finish -> second command must proceed with fencing_token=2.
        release_first.set()
        t1.join(timeout=5.0)
        t2.join(timeout=5.0)

        self.assertEqual(events, ["first_start:1", "first_end", "second_start:2"])

    def test_heartbeat_keeps_lock_alive_past_initial_ttl(self):
        lock_store = InMemoryDistributedLockStore()

        with acquire_cli_write_lock(
            lock_store,
            command_name="sync",
            ttl_seconds=1,
            heartbeat_seconds=0.15,
            poll_seconds=0.02,
            notify_waiting=None,
        ) as handle:
            time.sleep(1.25)
            self.assertFalse(handle.lock_lost_event.is_set())
            handle.ensure_still_held()
            # Contender must still be blocked because heartbeat extended the 1s TTL.
            contender = lock_store.try_acquire(
                CLI_WRITE_LOCK_KEY, owner="other-cli", ttl_seconds=10
            )
            self.assertIsNone(contender)

        # Immediately after exiting context, lock is released.
        after = lock_store.try_acquire(
            CLI_WRITE_LOCK_KEY, owner="other-cli", ttl_seconds=10
        )
        self.assertIsNotNone(after)

    def test_lock_lost_event_fires_when_heartbeat_renew_returns_false(self):
        lock_store = InMemoryDistributedLockStore()
        mock_store = MagicMock(wraps=lock_store)
        mock_store.renew.return_value = False

        with acquire_cli_write_lock(
            mock_store,
            command_name="clean",
            ttl_seconds=30,
            heartbeat_seconds=0.02,
            poll_seconds=0.01,
            notify_waiting=None,
        ) as handle:
            self.assertTrue(handle.lock_lost_event.wait(timeout=2.0))
            with self.assertRaises(CliWriteLockLostError):
                handle.ensure_still_held()

    def test_crash_recovery_after_ttl_expiry(self):
        now = [datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)]
        lock_store = InMemoryDistributedLockStore(now_fn=lambda: now[0])

        # Simulate a crashed process that acquired the lock and never released it.
        crashed_lease = lock_store.try_acquire(
            CLI_WRITE_LOCK_KEY,
            owner="crashed-cli",
            ttl_seconds=60,
            metadata={"command": "sync", "host": "dead-host", "pid": 99999},
        )
        assert crashed_lease is not None

        # Advance clock past the 60s TTL.
        now[0] += timedelta(seconds=61)

        with acquire_cli_write_lock(
            lock_store,
            command_name="delete",
            ttl_seconds=60,
            heartbeat_seconds=10.0,
            poll_seconds=0.01,
            notify_waiting=None,
        ) as handle:
            self.assertEqual(handle.lease.fencing_token, 2)

    def test_releases_lock_immediately_on_keyboard_interrupt(self):
        lock_store = InMemoryDistributedLockStore()

        with self.assertRaises(KeyboardInterrupt):
            with acquire_cli_write_lock(
                lock_store,
                command_name="sync",
                ttl_seconds=60,
                heartbeat_seconds=10.0,
                notify_waiting=None,
            ):
                raise KeyboardInterrupt()

        # Lock must be released immediately so another CLI run can proceed.
        next_lease = lock_store.try_acquire(
            CLI_WRITE_LOCK_KEY, owner="next-cli", ttl_seconds=60
        )
        self.assertIsNotNone(next_lease)
        assert next_lease is not None
        self.assertEqual(next_lease.fencing_token, 2)

    def test_ctrl_c_while_waiting_preserves_active_holder_lock(self):
        lock_store = InMemoryDistributedLockStore()
        holder_lease = lock_store.try_acquire(
            CLI_WRITE_LOCK_KEY,
            owner="active-cli",
            ttl_seconds=60,
            metadata={"command": "sync", "host": "macbook", "pid": 42},
        )
        assert holder_lease is not None

        messages: list[str] = []

        def interrupt_sleep(_seconds: float) -> None:
            raise KeyboardInterrupt()

        with self.assertRaises(KeyboardInterrupt):
            with acquire_cli_write_lock(
                lock_store,
                command_name="add",
                sleep_fn=interrupt_sleep,
                notify_waiting=messages.append,
            ):
                pass

        self.assertEqual(len(messages), 1)
        self.assertIn("pid=42", messages[0])
        info = lock_store.get_lock_info(CLI_WRITE_LOCK_KEY)
        assert info is not None
        self.assertEqual(info.owner, "active-cli")
        self.assertEqual(info.fencing_token, 1)
