from datetime import datetime, timedelta, timezone
import unittest

from photos_drive.shared.core.locks.inmemory_distributed_lock import (
    InMemoryDistributedLockStore,
)


class TestInMemoryDistributedLockStore(unittest.TestCase):
    def test_acquire_renew_release_and_expiry(self):
        now = [datetime(2026, 12, 26, 0, 0, 0, tzinfo=timezone.utc)]
        store = InMemoryDistributedLockStore(now_fn=lambda: now[0])

        self.assertIsNone(store.get_lock_info("k1"))
        lease1 = store.try_acquire("k1", owner="a", ttl_seconds=10, metadata={"p": 1})
        assert lease1 is not None
        self.assertEqual(lease1.fencing_token, 1)
        self.assertIsNone(store.try_acquire("k1", owner="b", ttl_seconds=10))

        self.assertTrue(store.renew("k1", owner="a", fencing_token=1, ttl_seconds=20))
        self.assertFalse(store.renew("k1", owner="b", fencing_token=1, ttl_seconds=20))

        store.release("k1", owner="wrong", fencing_token=1)
        self.assertIsNone(store.try_acquire("k1", owner="b", ttl_seconds=10))

        store.release("k1", owner="a", fencing_token=1)
        lease2 = store.try_acquire("k1", owner="b", ttl_seconds=10)
        assert lease2 is not None
        self.assertEqual(lease2.fencing_token, 2)

        now[0] += timedelta(seconds=15)
        self.assertFalse(store.renew("k1", owner="b", fencing_token=2, ttl_seconds=10))
        lease3 = store.try_acquire("k1", owner="c", ttl_seconds=10)
        assert lease3 is not None
        self.assertEqual(lease3.fencing_token, 3)
