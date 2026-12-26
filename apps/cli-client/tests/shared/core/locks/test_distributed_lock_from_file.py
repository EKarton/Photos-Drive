from datetime import datetime, timedelta, timezone
import os
import shutil
import tempfile
import unittest

from photos_drive.shared.core.locks.distributed_lock_from_file import (
    DistributedLockFromFile,
)


class TestDistributedLockFromFile(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp(prefix="lock_file_test_")
        self.base_file_path = os.path.join(self.temp_dir, "config.ini")
        with open(self.base_file_path, "w", encoding="utf-8") as f:
            f.write("")

    def tearDown(self):
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_acquire_block_release_and_monotonic_fencing(self):
        lock_store = DistributedLockFromFile(self.base_file_path)

        lease1 = lock_store.try_acquire(
            "token_refresh:acct-1",
            owner="owner-1",
            ttl_seconds=30,
            metadata={"app": "cli"},
        )
        self.assertIsNotNone(lease1)
        assert lease1 is not None
        self.assertEqual(lease1.fencing_token, 1)

        info = lock_store.get_lock_info("token_refresh:acct-1")
        self.assertIsNotNone(info)
        assert info is not None
        self.assertEqual(info.owner, "owner-1")
        self.assertEqual(info.fencing_token, 1)
        self.assertEqual(info.metadata, {"app": "cli"})

        # Contender blocked.
        self.assertIsNone(
            lock_store.try_acquire(
                "token_refresh:acct-1", owner="owner-2", ttl_seconds=30
            )
        )

        # Wrong owner cannot release.
        lock_store.release("token_refresh:acct-1", owner="wrong", fencing_token=1)
        self.assertIsNotNone(lock_store.get_lock_info("token_refresh:acct-1"))

        # Correct owner releases.
        lock_store.release("token_refresh:acct-1", owner="owner-1", fencing_token=1)
        self.assertIsNone(lock_store.get_lock_info("token_refresh:acct-1"))

        # Re-acquire increments fencing token to 2.
        lease2 = lock_store.try_acquire(
            "token_refresh:acct-1", owner="owner-2", ttl_seconds=30
        )
        assert lease2 is not None
        self.assertEqual(lease2.fencing_token, 2)

    def test_stale_lock_recovery_and_renew(self):
        current_time = [datetime(2026, 12, 26, 0, 0, 0, tzinfo=timezone.utc)]
        lock_store = DistributedLockFromFile(
            self.base_file_path, now_fn=lambda: current_time[0]
        )

        lease1 = lock_store.try_acquire("cli_write", owner="owner-1", ttl_seconds=10)
        assert lease1 is not None

        current_time[0] += timedelta(seconds=5)
        self.assertTrue(
            lock_store.renew(
                "cli_write", owner="owner-1", fencing_token=1, ttl_seconds=20
            )
        )
        self.assertFalse(
            lock_store.renew(
                "cli_write", owner="wrong", fencing_token=1, ttl_seconds=20
            )
        )

        # Advance past renewed expiry -> stale takeover.
        current_time[0] += timedelta(seconds=25)
        self.assertFalse(
            lock_store.renew(
                "cli_write", owner="owner-1", fencing_token=1, ttl_seconds=20
            )
        )
        lease2 = lock_store.try_acquire("cli_write", owner="owner-2", ttl_seconds=10)
        self.assertIsNotNone(lease2)
        assert lease2 is not None
        self.assertEqual(lease2.fencing_token, 2)

        # Missing owner.json with old mtime is recovered as stale.
        lock_store.release("cli_write", owner="owner-2", fencing_token=2)
        lock_dir = f"{self.base_file_path}.cli_write.lock"
        os.mkdir(lock_dir)
        old_ts = (current_time[0] - timedelta(hours=1)).timestamp()
        os.utime(lock_dir, (old_ts, old_ts))

        lease3 = lock_store.try_acquire("cli_write", owner="owner-3", ttl_seconds=10)
        self.assertIsNotNone(lease3)
        assert lease3 is not None
        self.assertEqual(lease3.fencing_token, 3)

        # Corrupted expiresAt in owner.json fails renew and self-heals as stale.
        with open(os.path.join(lock_dir, "owner.json"), "w", encoding="utf-8") as f:
            f.write(
                '{"owner":"owner-3","fencingToken":3,'
                '"acquiredAt":"2026-12-26T00:00:00Z","expiresAt":"not-a-date"}'
            )
        self.assertFalse(
            lock_store.renew(
                "cli_write", owner="owner-3", fencing_token=3, ttl_seconds=10
            )
        )
        lease4 = lock_store.try_acquire("cli_write", owner="owner-4", ttl_seconds=10)
        self.assertIsNotNone(lease4)
        assert lease4 is not None
        self.assertEqual(lease4.fencing_token, 4)
