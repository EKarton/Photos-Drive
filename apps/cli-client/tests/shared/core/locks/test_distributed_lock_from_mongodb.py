from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import MagicMock

from photos_drive.shared.core.locks.distributed_lock_from_mongodb import (
    DATABASE_NAME,
    DISTRIBUTED_LOCKS_COLLECTION,
    DistributedLockFromMongoDb,
)
from photos_drive.shared.core.testing import create_mock_mongo_client


class TestDistributedLockFromMongoDb(unittest.TestCase):
    def setUp(self):
        self.mock_client = create_mock_mongo_client()
        self.lock_store = DistributedLockFromMongoDb(self.mock_client)

    def tearDown(self):
        self.mock_client.close()

    def test_try_acquire_blocks_contenders_and_monotonic_fencing(self):
        lease1 = self.lock_store.try_acquire(
            "token_refresh:acct-1",
            owner="owner-1",
            ttl_seconds=30,
            metadata={"cmd": "sync"},
        )
        self.assertIsNotNone(lease1)
        assert lease1 is not None
        self.assertEqual(lease1.fencing_token, 1)
        self.assertEqual(lease1.metadata, {"cmd": "sync"})

        # Contender cannot acquire while active.
        contender = self.lock_store.try_acquire(
            "token_refresh:acct-1", owner="owner-2", ttl_seconds=30
        )
        self.assertIsNone(contender)

        # Wrong owner cannot release.
        self.lock_store.release("token_refresh:acct-1", owner="wrong", fencing_token=1)
        self.assertIsNone(
            self.lock_store.try_acquire(
                "token_refresh:acct-1", owner="owner-2", ttl_seconds=30
            )
        )

        # Correct owner releases without deleting document.
        self.lock_store.release(
            "token_refresh:acct-1", owner="owner-1", fencing_token=1
        )
        info = self.lock_store.get_lock_info("token_refresh:acct-1")
        self.assertIsNotNone(info)
        assert info is not None
        self.assertIsNone(info.owner)
        self.assertEqual(info.fencing_token, 1)
        self.assertEqual(info.expires_at, datetime(1970, 1, 1, tzinfo=timezone.utc))

        # Re-acquire increments fencing_token to 2.
        lease2 = self.lock_store.try_acquire(
            "token_refresh:acct-1", owner="owner-2", ttl_seconds=30
        )
        self.assertIsNotNone(lease2)
        assert lease2 is not None
        self.assertEqual(lease2.fencing_token, 2)

    def test_expired_lease_takeover_and_renew(self):
        lease1 = self.lock_store.try_acquire("cli_write", owner="cli-1", ttl_seconds=30)
        assert lease1 is not None

        self.assertTrue(
            self.lock_store.renew(
                "cli_write", owner="cli-1", fencing_token=1, ttl_seconds=60
            )
        )
        self.assertFalse(
            self.lock_store.renew(
                "cli_write", owner="cli-2", fencing_token=1, ttl_seconds=60
            )
        )
        self.assertFalse(
            self.lock_store.renew(
                "cli_write", owner="cli-1", fencing_token=99, ttl_seconds=60
            )
        )

        # Force expiration using MongoDB server clock -> next contender takes over.
        expired_at = self.lock_store._get_server_now_naive_utc() - timedelta(seconds=5)
        self.mock_client[DATABASE_NAME][DISTRIBUTED_LOCKS_COLLECTION].update_one(
            {"_id": "cli_write"},
            {"$set": {"expires_at": expired_at}},
        )
        lease2 = self.lock_store.try_acquire("cli_write", owner="cli-2", ttl_seconds=30)
        self.assertIsNotNone(lease2)
        assert lease2 is not None
        self.assertEqual(lease2.owner, "cli-2")
        self.assertEqual(lease2.fencing_token, 2)

    def test_get_lock_info_returns_none_when_missing(self):
        self.assertIsNone(self.lock_store.get_lock_info("missing-key"))

    def test_uses_mongodb_hello_local_time_when_available(self):
        fixed_server_time = datetime(2026, 12, 26, 12, 0, 0, tzinfo=timezone.utc)
        fake_db = MagicMock()
        fake_db.command.return_value = {"localTime": fixed_server_time}
        fake_client = MagicMock()
        fake_client.__getitem__.return_value = fake_db

        store = DistributedLockFromMongoDb(fake_client)
        self.assertEqual(
            store._get_server_now_naive_utc(), datetime(2026, 12, 26, 12, 0, 0)
        )
