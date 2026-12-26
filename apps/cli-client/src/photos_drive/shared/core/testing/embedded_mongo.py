import os
from pathlib import Path
import threading
import uuid

from pymongo import MongoClient
from testcontainers.mongodb import MongoDbContainer

# Matches MongoDB Atlas M0 Free Tier major version (8.0).
DEFAULT_MONGODB_IMAGE = 'mongo:8.0'

_server_lock = threading.Lock()
_singleton_server: 'EmbeddedMongoServer | None' = None


def _configure_docker_host() -> None:
    """
    Points `DOCKER_HOST` at OrbStack / Docker Desktop user sockets on macOS
    when `/var/run/docker.sock` is not present.
    """
    if os.environ.get('DOCKER_HOST') or Path('/var/run/docker.sock').exists():
        return

    for candidate in (
        Path.home() / '.orbstack' / 'run' / 'docker.sock',
        Path.home() / '.docker' / 'run' / 'docker.sock',
    ):
        if candidate.exists():
            os.environ['DOCKER_HOST'] = f'unix://{candidate}'
            return


class EmbeddedMongoServer:
    """
    Manages a single session-scoped MongoDB container via `testcontainers`,
    shared across tests with isolated database prefixes per client.
    """

    def __init__(self, image: str | None = None) -> None:
        self._image = (
            image
            or os.environ.get('PHOTOS_DRIVE_MONGODB_IMAGE')
            or DEFAULT_MONGODB_IMAGE
        )
        self._container: MongoDbContainer | None = None
        self._client: MongoClient | None = None
        self._lock = threading.Lock()

    def start(self) -> None:
        with self._lock:
            if self._container is not None and self._client is not None:
                return

            _configure_docker_host()
            self._container = MongoDbContainer(self._image)
            self._container.start()
            self._client = self._container.get_connection_client()

    def get_client(self) -> MongoClient:
        if self._client is None or self._container is None:
            self.start()
        assert self._client is not None
        return self._client

    def create_isolated_database_prefix(self) -> str:
        return f'pd_{uuid.uuid4().hex[:16]}'

    def stop(self) -> None:
        with self._lock:
            if self._client is not None:
                self._client.close()
                self._client = None
            if self._container is not None:
                self._container.stop()
                self._container = None


def get_embedded_mongo_server() -> EmbeddedMongoServer:
    global _singleton_server
    with _server_lock:
        if _singleton_server is None:
            _singleton_server = EmbeddedMongoServer()
            _singleton_server.start()
        return _singleton_server


def stop_embedded_mongo_server() -> None:
    global _singleton_server
    with _server_lock:
        if _singleton_server is not None:
            _singleton_server.stop()
            _singleton_server = None
