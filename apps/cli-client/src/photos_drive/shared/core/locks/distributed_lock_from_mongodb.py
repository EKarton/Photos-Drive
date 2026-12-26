from datetime import datetime, timedelta, timezone
import time
from typing import Any, Optional

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.mongo_client import MongoClient
from typing_extensions import override

from photos_drive.shared.core.locks.distributed_lock import (
    DistributedLockInfo,
    DistributedLockLease,
    DistributedLockStore,
)

DATABASE_NAME = "photos_drive"
DISTRIBUTED_LOCKS_COLLECTION = "distributed_locks"
EPOCH_ZERO_NAIVE_UTC = datetime(1970, 1, 1)


def _to_naive_utc(dt: datetime) -> datetime:
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _to_aware_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class DistributedLockFromMongoDb(DistributedLockStore):
    """
    MongoDB implementation of DistributedLockStore.

    Uses single-document atomic operations and MongoDB server time (hello.localTime),
    requiring no replica set or multi-document transactions (compatible with standalone
    mongod, MongoDB Atlas M0, and mongomock). Lock documents are never deleted on
    release so fencing_token remains strictly monotonically increasing forever.
    """

    def __init__(self, mongodb_client: MongoClient):
        self.__mongodb_client = mongodb_client

    def __collection(self):
        return self.__mongodb_client[DATABASE_NAME][DISTRIBUTED_LOCKS_COLLECTION]

    def _get_server_now_naive_utc(self) -> datetime:
        try:
            res = self.__mongodb_client[DATABASE_NAME].command("hello")
            local_time = res.get("localTime")
            if isinstance(local_time, datetime):
                return _to_naive_utc(local_time)
        except (NotImplementedError, OperationFailure):
            # mongomock does not implement the 'hello' command.
            pass
        return _to_naive_utc(datetime.now(timezone.utc))

    @override
    def try_acquire(
        self,
        lock_key: str,
        owner: str,
        ttl_seconds: int,
        metadata: Optional[dict[str, Any]] = None,
    ) -> Optional[DistributedLockLease]:
        collection = self.__collection()
        server_now = self._get_server_now_naive_utc()
        expires_at = server_now + timedelta(seconds=ttl_seconds)
        acquired_at_monotonic = time.monotonic()

        # Steady-state path: atomically claim an existing expired/released lock doc.
        updated = collection.find_one_and_update(
            {
                "_id": lock_key,
                "expires_at": {"$lte": server_now},
            },
            {
                "$set": {
                    "owner": owner,
                    "acquired_at": server_now,
                    "expires_at": expires_at,
                    "metadata": metadata,
                },
                "$inc": {"fencing_token": 1},
            },
            return_document=ReturnDocument.AFTER,
            upsert=False,
        )

        if updated is not None:
            return DistributedLockLease(
                lock_key=lock_key,
                owner=owner,
                fencing_token=int(updated["fencing_token"]),
                acquired_at_monotonic=acquired_at_monotonic,
                expires_at=_to_aware_utc(updated["expires_at"]),
                metadata=metadata,
            )

        # First-time creation path: unique _id index guarantees strictly one winner.
        try:
            collection.insert_one(
                {
                    "_id": lock_key,
                    "owner": owner,
                    "fencing_token": 1,
                    "acquired_at": server_now,
                    "expires_at": expires_at,
                    "metadata": metadata,
                }
            )
            return DistributedLockLease(
                lock_key=lock_key,
                owner=owner,
                fencing_token=1,
                acquired_at_monotonic=acquired_at_monotonic,
                expires_at=_to_aware_utc(expires_at),
                metadata=metadata,
            )
        except DuplicateKeyError:
            return None

    @override
    def renew(
        self,
        lock_key: str,
        owner: str,
        fencing_token: int,
        ttl_seconds: int,
    ) -> bool:
        collection = self.__collection()
        server_now = self._get_server_now_naive_utc()
        new_expires_at = server_now + timedelta(seconds=ttl_seconds)

        result = collection.update_one(
            {
                "_id": lock_key,
                "owner": owner,
                "fencing_token": fencing_token,
                "expires_at": {"$gt": server_now},
            },
            {"$set": {"expires_at": new_expires_at}},
        )
        return result.modified_count == 1

    @override
    def release(
        self,
        lock_key: str,
        owner: str,
        fencing_token: int,
    ) -> None:
        self.__collection().update_one(
            {
                "_id": lock_key,
                "owner": owner,
                "fencing_token": fencing_token,
            },
            {
                "$set": {
                    "owner": None,
                    "expires_at": EPOCH_ZERO_NAIVE_UTC,
                }
            },
        )

    @override
    def get_lock_info(self, lock_key: str) -> Optional[DistributedLockInfo]:
        doc = self.__collection().find_one({"_id": lock_key})
        if doc is None:
            return None

        raw_acquired = doc.get("acquired_at")
        return DistributedLockInfo(
            lock_key=str(doc["_id"]),
            owner=doc.get("owner"),
            fencing_token=int(doc["fencing_token"]),
            acquired_at=_to_aware_utc(raw_acquired) if raw_acquired else None,
            expires_at=_to_aware_utc(doc["expires_at"]),
            metadata=doc.get("metadata"),
        )
