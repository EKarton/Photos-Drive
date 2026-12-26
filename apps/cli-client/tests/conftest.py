from collections.abc import Iterator

import pytest

from photos_drive.shared.core.testing.embedded_mongo import (
    get_embedded_mongo_server,
    stop_embedded_mongo_server,
)


@pytest.fixture(scope='session', autouse=True)
def embedded_mongo_server() -> Iterator[None]:
    """
    Starts a single embedded `mongod` instance before any test (including
    pyfakefs tests) runs, and shuts it down cleanly at the end of the session.
    """
    get_embedded_mongo_server()
    try:
        yield
    finally:
        stop_embedded_mongo_server()
