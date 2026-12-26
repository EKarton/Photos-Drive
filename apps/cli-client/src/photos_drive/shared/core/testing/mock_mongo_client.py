from typing import Any, cast
from unittest.mock import Mock

from pymongo import MongoClient
from pymongo.client_session import ClientSession
from pymongo.collection import Collection
from pymongo.database import Database

from photos_drive.shared.core.testing.embedded_mongo import (
    get_embedded_mongo_server,
)


class _IsolatedCollection:
    """
    Wraps a real PyMongo Collection so mock transaction sessions passed by unit
    tests are safely ignored while all queries execute against real `mongod`.
    """

    def __init__(self, collection: Collection[Any]) -> None:
        self._collection = collection
        self.list_search_indexes = Mock(return_value=[])

    def __getattr__(self, name: str) -> Any:
        attr = getattr(self._collection, name)
        if not callable(attr):
            return attr

        def _wrapped(*args: Any, **kwargs: Any) -> Any:
            session = kwargs.get('session')
            if session is not None and not isinstance(session, ClientSession):
                kwargs['session'] = None
            return attr(*args, **kwargs)

        return _wrapped


class _IsolatedDatabase:
    """
    Wraps a real PyMongo Database with configurable `dbStats` output for testing
    storage-limit and sharding behavior.
    """

    def __init__(self, database: Database[Any], db_stats: dict[str, int]) -> None:
        self._database = database
        self._db_stats = db_stats
        self._collections: dict[str, _IsolatedCollection] = {}

    def __getitem__(self, collection_name: str) -> _IsolatedCollection:
        if collection_name not in self._collections:
            self._collections[collection_name] = _IsolatedCollection(
                self._database[collection_name]
            )
        return self._collections[collection_name]

    def command(self, command: Any, *args: Any, **kwargs: Any) -> Any:
        if (isinstance(command, dict) and 'dbStats' in command) or (
            command == 'dbStats'
        ):
            return dict(self._db_stats)
        return self._database.command(command, *args, **kwargs)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._database, name)


class _IsolatedMongoClient:
    """
    Provides an isolated view over the shared embedded `mongod` server so each
    test client gets its own database namespace without spinning up separate
    `mongod` processes per test.
    """

    def __init__(
        self,
        real_client: MongoClient[Any],
        db_prefix: str,
        db_stats: dict[str, int],
    ) -> None:
        self._real_client = real_client
        self._db_prefix = db_prefix
        self._db_stats = db_stats
        self._databases: dict[str, _IsolatedDatabase] = {}
        self._created_db_names: set[str] = set()

        mock_session = Mock()
        mock_session.__bool__ = Mock(return_value=False)
        mock_session.start_transaction = Mock()
        mock_session.commit_transaction = Mock()
        mock_session.abort_transaction = Mock()
        mock_session.end_session = Mock()
        self.start_session = Mock(return_value=mock_session)

    @property
    def admin(self) -> Database[Any]:
        return self._real_client.admin

    def __getitem__(self, db_name: str) -> Any:
        if db_name == 'admin':
            return self._real_client['admin']

        if db_name not in self._databases:
            actual_db_name = (
                self._db_prefix
                if db_name == 'photos_drive'
                else f'{self._db_prefix}_{db_name}'
            )
            self._created_db_names.add(actual_db_name)
            self._databases[db_name] = _IsolatedDatabase(
                self._real_client[actual_db_name],
                self._db_stats,
            )
        return self._databases[db_name]

    def close(self) -> None:
        for actual_db_name in list(self._created_db_names):
            try:
                self._real_client.drop_database(actual_db_name)
            except Exception:
                pass
        self._created_db_names.clear()
        self._databases.clear()

    def __enter__(self) -> '_IsolatedMongoClient':
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._real_client, name)


def create_mock_mongo_client(
    total_free_storage_size: int = 1000,
    storage_size: int = 0,
    objects: int = 0,
) -> MongoClient:
    """
    Creates an isolated MongoDB client backed by the embedded local `mongod`
    server, with configurable `dbStats` storage metrics for testing.

    Args:
        total_free_storage_size (int): The total free storage size reported by dbStats.
        storage_size (int): The storage size reported by dbStats.
        objects (int): The object count reported by dbStats.

    Returns:
        MongoClient: An isolated MongoDB client backed by real `mongod`.
    """
    server = get_embedded_mongo_server()
    real_client = server.get_client()
    db_prefix = server.create_isolated_database_prefix()
    db_stats = {
        'totalFreeStorageSize': total_free_storage_size,
        'storageSize': storage_size,
        'objects': objects,
    }
    return cast(
        MongoClient,
        _IsolatedMongoClient(
            real_client=real_client,
            db_prefix=db_prefix,
            db_stats=db_stats,
        ),
    )
