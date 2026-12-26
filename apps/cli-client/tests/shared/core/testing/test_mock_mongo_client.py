import unittest
from unittest.mock import patch

from photos_drive.shared.core.testing.embedded_mongo import (
    DEFAULT_MONGODB_VERSION,
    _resolve_download_spec,
    get_embedded_mongo_server,
)
from photos_drive.shared.core.testing.mock_mongo_client import (
    create_mock_mongo_client,
)


class TestEmbeddedMongoDownloadSpec(unittest.TestCase):
    def test_macos_x86_64(self):
        with (
            patch('sys.platform', 'darwin'),
            patch('platform.machine', return_value='x86_64'),
        ):
            url, filename, kind = _resolve_download_spec('8.0.40')

        self.assertEqual(
            url,
            'https://fastdl.mongodb.org/osx/mongodb-macos-x86_64-8.0.40.tgz',
        )
        self.assertEqual(filename, 'mongod-x64-darwin-8.0.40')
        self.assertEqual(kind, 'tgz')

    def test_macos_arm64(self):
        with (
            patch('sys.platform', 'darwin'),
            patch('platform.machine', return_value='arm64'),
        ):
            url, filename, kind = _resolve_download_spec('8.0.40')

        self.assertEqual(
            url,
            'https://fastdl.mongodb.org/osx/mongodb-macos-arm64-8.0.40.tgz',
        )
        self.assertEqual(filename, 'mongod-arm64-darwin-8.0.40')
        self.assertEqual(kind, 'tgz')

    def test_linux_ubuntu2404_x86_64(self):
        with (
            patch('sys.platform', 'linux'),
            patch('platform.machine', return_value='x86_64'),
            patch(
                'photos_drive.shared.core.testing.embedded_mongo.'
                '_read_linux_os_release',
                return_value={'ID': 'ubuntu', 'VERSION_ID': '24.04'},
            ),
        ):
            url, filename, kind = _resolve_download_spec('8.0.40')

        self.assertEqual(
            url,
            'https://fastdl.mongodb.org/linux/'
            'mongodb-linux-x86_64-ubuntu2404-8.0.40.tgz',
        )
        self.assertEqual(filename, 'mongod-x64-ubuntu2404-8.0.40')
        self.assertEqual(kind, 'tgz')

    def test_windows_x86_64(self):
        with (
            patch('sys.platform', 'win32'),
            patch('platform.machine', return_value='AMD64'),
        ):
            url, filename, kind = _resolve_download_spec('8.0.40')

        self.assertEqual(
            url,
            'https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-8.0.40.zip',
        )
        self.assertEqual(filename, 'mongod-x64-win32-8.0.40.exe')
        self.assertEqual(kind, 'zip')


class TestCreateMockMongoClient(unittest.TestCase):
    def test_server_runs_expected_mongodb_version(self):
        server = get_embedded_mongo_server()
        build_info = server.get_client().admin.command('buildInfo')
        self.assertEqual(build_info['version'], DEFAULT_MONGODB_VERSION)

    def test_clients_are_isolated_and_support_db_stats_and_ping(self):
        client_1 = create_mock_mongo_client(
            total_free_storage_size=4096, storage_size=128, objects=2
        )
        client_2 = create_mock_mongo_client(
            total_free_storage_size=8192, storage_size=256, objects=5
        )
        try:
            self.assertEqual(client_1.admin.command('ping')['ok'], 1.0)
            client_1['photos_drive']['albums'].insert_one({'name': 'A'})
            client_2['photos_drive']['albums'].insert_one({'name': 'B'})

            docs_1 = list(client_1['photos_drive']['albums'].find({}))
            docs_2 = list(client_2['photos_drive']['albums'].find({}))
            self.assertEqual([d['name'] for d in docs_1], ['A'])
            self.assertEqual([d['name'] for d in docs_2], ['B'])

            stats_1 = client_1['photos_drive'].command({'dbStats': 1, 'freeStorage': 1})
            stats_2 = client_2['photos_drive'].command({'dbStats': 1, 'freeStorage': 1})
            self.assertEqual(stats_1['totalFreeStorageSize'], 4096)
            self.assertEqual(stats_1['storageSize'], 128)
            self.assertEqual(stats_1['objects'], 2)
            self.assertEqual(stats_2['totalFreeStorageSize'], 8192)
        finally:
            client_1.close()
            client_2.close()
