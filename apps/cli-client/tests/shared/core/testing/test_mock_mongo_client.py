import unittest

from photos_drive.shared.core.testing.embedded_mongo import (
    get_embedded_mongo_server,
)
from photos_drive.shared.core.testing.mock_mongo_client import (
    create_mock_mongo_client,
)


class TestCreateMockMongoClient(unittest.TestCase):
    def test_server_runs_mongodb_8_0(self):
        server = get_embedded_mongo_server()
        build_info = server.get_client().admin.command('buildInfo')
        self.assertTrue(build_info['version'].startswith('8.0.'))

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
