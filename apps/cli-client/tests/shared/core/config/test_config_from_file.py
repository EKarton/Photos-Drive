from datetime import datetime, timezone
import os
import tempfile
import unittest

from bson.objectid import ObjectId
from google.oauth2.credentials import Credentials

from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.config.config import (
    AddGPhotosConfigRequest,
    AddMongoDbConfigRequest,
    CommitRefreshedCredentialsRequest,
    MarkGPhotosReauthRequiredRequest,
    UpdateGPhotosConfigRequest,
    UpdateMongoDbConfigRequest,
)
from photos_drive.shared.core.config.config_from_file import (
    ConfigFromFile,
)


class TestConfigFromFile(unittest.TestCase):

    def setUp(self):
        self.temp_file = tempfile.NamedTemporaryFile(delete=False)
        self.temp_file_path = self.temp_file.name
        self.temp_file.close()

    def tearDown(self):
        os.unlink(self.temp_file_path)

    def test_get_mongodb_configs(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = TestGPhotos\n'
                + 'read_write_token = test_token\n'
                + 'read_write_refresh_token = test_refresh_token\n'
                + 'read_write_client_id = test_client_id\n'
                + 'read_write_client_secret = test_client_secret\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1c]\n'
                + 'type = root_album\n'
                + 'client_id = 5f50c31e8a7d4b1c9c9b0b1b\n'
                + 'object_id = 5f50c31e8a7d4b1c9c9b0b1d\n'
            )

        config = ConfigFromFile(self.temp_file_path)
        clients = config.get_mongodb_configs()

        self.assertEqual(len(clients), 1)
        self.assertEqual(clients[0].id, ObjectId("5f50c31e8a7d4b1c9c9b0b1a"))
        self.assertEqual(clients[0].name, "TestMongoDB")
        self.assertEqual(
            clients[0].read_write_connection_string, "mongodb://localhost:27017"
        )
        self.assertEqual(
            clients[0].read_only_connection_string, "mongodb://localhost:27016"
        )

    def test_add_mongodb_config(self):
        request = AddMongoDbConfigRequest(
            name="bob@gmail.com",
            read_write_connection_string="mongodb://localhost:27017",
            read_only_connection_string="mongodb://localhost:27016",
        )
        config_file = ConfigFromFile(self.temp_file_path)
        config = config_file.add_mongodb_config(request)

        self.assertEqual(config.name, request.name)
        self.assertEqual(
            config.read_write_connection_string, request.read_write_connection_string
        )
        self.assertEqual(
            config.read_only_connection_string, request.read_only_connection_string
        )
        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertEqual(
                content,
                f'[{config.id}]\n'
                + 'type = mongodb_config\n'
                + 'name = bob@gmail.com\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
                + '\n',
            )

    def test_update_mongodb_config(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
            )
        config = ConfigFromFile(self.temp_file_path)

        request = UpdateMongoDbConfigRequest(
            id=ObjectId("5f50c31e8a7d4b1c9c9b0b1a"),
            new_name="bob@gmail.com",
            new_read_write_connection_string="mongodb://localhost:27020",
            new_read_only_connection_string="mongodb://localhost:27021",
        )
        config.update_mongodb_config(request)

        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertEqual(
                content,
                "[5f50c31e8a7d4b1c9c9b0b1a]\n"
                + "type = mongodb_config\n"
                + "name = bob@gmail.com\n"
                + "read_write_connection_string = mongodb://localhost:27020\n"
                + "read_only_connection_string = mongodb://localhost:27021\n"
                + "\n",
            )

    def test_update_mongodb_client_unknown_id(self):
        config = ConfigFromFile(self.temp_file_path)
        request = UpdateMongoDbConfigRequest(
            id=ObjectId("5f50c31e8a7d4b1c9c9b0b1a"),
            new_name="bob@gmail.com",
            new_read_write_connection_string="mongodb://localhost:27020",
            new_read_only_connection_string="mongodb://localhost:27021",
        )

        with self.assertRaisesRegex(ValueError, "Cannot find MongoDB config .*"):
            config.update_mongodb_config(request)

    def test_update_mongodb_client_invalid_id(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = TestGPhotos\n'
                + 'read_write_token = test_token\n'
                + 'read_write_refresh_token = test_refresh_token\n'
                + 'read_write_client_id = test_client_id\n'
                + 'read_write_client_secret = test_client_secret\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
            )

        config = ConfigFromFile(self.temp_file_path)
        request = UpdateMongoDbConfigRequest(
            id=ObjectId("5f50c31e8a7d4b1c9c9b0b1b"),
            new_name="bob@gmail.com",
            new_read_write_connection_string="mongodb://localhost:27020",
            new_read_only_connection_string="mongodb://localhost:27021",
        )

        with self.assertRaisesRegex(ValueError, "ID .* is not a MongoDB config"):
            config.update_mongodb_config(request)

    def test_get_gphotos_configs(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = TestGPhotos\n'
                + 'read_write_token = test_token\n'
                + 'read_write_refresh_token = test_refresh_token\n'
                + 'read_write_client_id = test_client_id\n'
                + 'read_write_client_secret = test_client_secret\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1c]\n'
                + 'type = root_album\n'
                + 'client_id = 5f50c31e8a7d4b1c9c9b0b1b\n'
                + 'object_id = 5f50c31e8a7d4b1c9c9b0b1d\n'
            )

        config_file = ConfigFromFile(self.temp_file_path)
        configs = config_file.get_gphotos_configs()

        self.assertEqual(len(configs), 1)
        self.assertEqual(configs[0].id, ObjectId("5f50c31e8a7d4b1c9c9b0b1b"))
        self.assertEqual(configs[0].name, "TestGPhotos")
        self.assertEqual(configs[0].read_write_credentials.token, "test_token")
        self.assertEqual(
            configs[0].read_write_credentials.refresh_token, "test_refresh_token"
        )
        self.assertEqual(configs[0].read_write_credentials.client_id, "test_client_id")
        self.assertEqual(
            configs[0].read_write_credentials.client_secret, "test_client_secret"
        )
        self.assertEqual(
            configs[0].read_write_credentials.token_uri,
            "https://oauth2.googleapis.com/token",
        )

    def test_add_gphotos_config(self):
        request = AddGPhotosConfigRequest(
            name='bob@gmail.com',
            read_write_credentials=Credentials(
                token="token1",
                refresh_token="refresh_token_1",
                token_uri="https://oauth2.googleapis.com/token",
                client_id="client_id_1",
                client_secret="client_secret_1",
            ),
        )
        config_file = ConfigFromFile(self.temp_file_path)
        config = config_file.add_gphotos_config(request)

        self.assertEqual(config.name, request.name)
        self.assert_credentials_are_equal(
            config.read_write_credentials, request.read_write_credentials
        )
        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertEqual(
                content,
                f"[{config.id}]\n"
                + "type = gphotos_config\n"
                + "name = bob@gmail.com\n"
                + "read_write_token = token1\n"
                + "read_write_refresh_token = refresh_token_1\n"
                + "read_write_client_id = client_id_1\n"
                + "read_write_client_secret = client_secret_1\n"
                + "read_write_token_uri = https://oauth2.googleapis.com/token\n"
                + "\n",
            )

    def test_update_gphotos_config(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = TestGPhotos\n'
                + 'read_write_token = test_token\n'
                + 'read_write_refresh_token = test_refresh_token\n'
                + 'read_write_client_id = test_client_id\n'
                + 'read_write_client_secret = test_client_secret\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
            )
        config_file = ConfigFromFile(self.temp_file_path)

        request = UpdateGPhotosConfigRequest(
            id=ObjectId('5f50c31e8a7d4b1c9c9b0b1b'),
            new_name='bob@gmail.com',
            new_read_write_credentials=Credentials(
                token="123",
                refresh_token="456",
                token_uri="https://yahoo.googleapis.com/token",
                client_id="myId",
                client_secret="mySecret",
            ),
        )
        config_file.update_gphotos_config(request)

        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertEqual(
                content,
                '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = bob@gmail.com\n'
                + 'read_write_token = 123\n'
                + 'read_write_refresh_token = 456\n'
                + 'read_write_client_id = myId\n'
                + 'read_write_client_secret = mySecret\n'
                + 'read_write_token_uri = https://yahoo.googleapis.com/token\n'
                + 'token_version = 1\n'
                + 'auth_status = ACTIVE\n'
                + "\n",
            )

    def test_dual_key_read_fenced_commit_reauth_and_expiry_round_trip(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = LegacyWebApi\n'
                + 'read_write_credentials_token = legacy_at\n'
                + 'read_write_credentials_refresh_token = legacy_rt\n'
                + 'read_write_credentials_client_id = legacy_cid\n'
                + 'read_write_credentials_client_secret = legacy_csec\n'
                + 'read_write_credentials_token_uri = '
                + 'https://oauth2.googleapis.com/token\n'
            )

        config_file = ConfigFromFile(self.temp_file_path)
        acct_id = ObjectId('5f50c31e8a7d4b1c9c9b0b1b')
        loaded = config_file.get_gphotos_config_by_id(acct_id)
        self.assertEqual(loaded.read_write_credentials.token, 'legacy_at')
        self.assertEqual(loaded.token_version, 0)

        future_expiry = datetime(2099, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
        ok = config_file.commit_refreshed_credentials(
            CommitRefreshedCredentialsRequest(
                id=acct_id,
                expected_token_version=0,
                fencing_token=3,
                new_credentials=Credentials(
                    token='fresh_at',
                    refresh_token='fresh_rt',
                    token_uri='https://oauth2.googleapis.com/token',
                    client_id='legacy_cid',
                    client_secret='legacy_csec',
                    expiry=future_expiry,
                ),
            )
        )
        self.assertTrue(ok)

        reloaded = config_file.get_gphotos_config_by_id(acct_id)
        self.assertEqual(reloaded.token_version, 1)
        self.assertEqual(reloaded.last_fencing_token, 3)
        self.assertEqual(reloaded.read_write_credentials.token, 'fresh_at')
        assert reloaded.read_write_credentials.expiry is not None
        self.assertIsNone(reloaded.read_write_credentials.expiry.tzinfo)
        self.assertFalse(reloaded.read_write_credentials.expired)

        # Stale fencing token rejected.
        self.assertFalse(
            config_file.commit_refreshed_credentials(
                CommitRefreshedCredentialsRequest(
                    id=acct_id,
                    expected_token_version=1,
                    fencing_token=3,
                    new_credentials=reloaded.read_write_credentials,
                )
            )
        )

        # Mark REAUTH_REQUIRED on matching version.
        config_file.mark_gphotos_reauth_required(
            MarkGPhotosReauthRequiredRequest(id=acct_id, expected_token_version=1)
        )
        self.assertEqual(
            config_file.get_gphotos_config_by_id(acct_id).auth_status,
            'REAUTH_REQUIRED',
        )

        # Percent signs in secrets/tokens do not trigger ConfigParser interpolation.
        committed_pct = config_file.commit_refreshed_credentials(
            CommitRefreshedCredentialsRequest(
                id=acct_id,
                expected_token_version=1,
                fencing_token=4,
                new_credentials=Credentials(
                    token='tok%40percent',
                    refresh_token='rt%2Fpercent',
                    token_uri='https://oauth2.googleapis.com/token',
                    client_id='legacy_cid',
                    client_secret='sec%25val',
                ),
            )
        )
        self.assertTrue(committed_pct)
        pct_reloaded = config_file.get_gphotos_config_by_id(acct_id)
        self.assertEqual(pct_reloaded.read_write_credentials.token, 'tok%40percent')
        self.assertEqual(
            pct_reloaded.read_write_credentials.refresh_token, 'rt%2Fpercent'
        )
        self.assertEqual(pct_reloaded.read_write_credentials.client_secret, 'sec%25val')
        self.assertIsNone(pct_reloaded.read_write_credentials.expiry)

    def test_ini_quoting_round_trip_with_atlas_uri_and_special_chars(self):
        atlas_rw = (
            'mongodb+srv://rw:p%40ss@cluster0.mongodb.net/?retryWrites=true&w=majority'
        )
        atlas_ro = (
            'mongodb+srv://ro:p%40ss@cluster0.mongodb.net/?retryWrites=true&w=majority'
        )
        with open(self.temp_file_path, 'w', encoding='utf-8') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = Atlas\n'
                + f'read_write_connection_string = {atlas_rw}\n'
                + f'read_only_connection_string = "{atlas_ro}"\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = "quoted" and "raw"\n'
                + 'read_write_token = old_at==\n'
                + 'read_write_refresh_token = old_rt\n'
                + 'read_write_client_id = cid\n'
                + 'read_write_client_secret = "sec;with#special"\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
            )

        config_file = ConfigFromFile(self.temp_file_path)
        mongo_configs = config_file.get_mongodb_configs()
        self.assertEqual(len(mongo_configs), 1)
        self.assertEqual(mongo_configs[0].read_write_connection_string, atlas_rw)
        self.assertEqual(mongo_configs[0].read_only_connection_string, atlas_ro)

        acct_id = ObjectId('5f50c31e8a7d4b1c9c9b0b1b')
        gp = config_file.get_gphotos_config_by_id(acct_id)
        self.assertEqual(gp.name, '"quoted" and "raw"')
        self.assertEqual(gp.read_write_credentials.token, 'old_at==')
        self.assertEqual(gp.read_write_credentials.client_secret, 'sec;with#special')

        # Commit refreshed credentials preserving `;` and `#` safely quoted on disk
        # while keeping `=` unquoted.
        ok = config_file.commit_refreshed_credentials(
            CommitRefreshedCredentialsRequest(
                id=acct_id,
                expected_token_version=0,
                fencing_token=1,
                new_credentials=Credentials(
                    token='new_at==',
                    refresh_token='new_rt',
                    token_uri='https://oauth2.googleapis.com/token',
                    client_id='cid',
                    client_secret='sec;with#special',
                ),
            )
        )
        self.assertTrue(ok)
        with open(self.temp_file_path, 'r', encoding='utf-8') as f:
            raw = f.read()
        self.assertIn(f'read_write_connection_string = {atlas_rw}\n', raw)
        self.assertIn('read_write_token = new_at==\n', raw)
        self.assertIn('read_write_client_secret = "sec;with#special"\n', raw)

        reloaded = config_file.get_gphotos_config_by_id(acct_id)
        self.assertEqual(reloaded.read_write_credentials.token, 'new_at==')
        self.assertEqual(
            reloaded.read_write_credentials.client_secret, 'sec;with#special'
        )

    def test_update_gphotos_config_unknown_id(self):
        config_file = ConfigFromFile(self.temp_file_path)

        request = UpdateGPhotosConfigRequest(
            id=ObjectId('5f50c31e8a7d4b1c9c9b0b1b'),
            new_name='bob@gmail.com',
            new_read_write_credentials=Credentials(
                token="123",
                refresh_token="456",
                token_uri="https://yahoo.googleapis.com/token",
                client_id="myId",
                client_secret="mySecret",
            ),
        )

        with self.assertRaisesRegex(ValueError, "Cannot find GPhotos config .*"):
            config_file.update_gphotos_config(request)

    def test_update_gphotos_config_invalid_id(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
            )
        config_file = ConfigFromFile(self.temp_file_path)

        request = UpdateGPhotosConfigRequest(
            id=ObjectId('5f50c31e8a7d4b1c9c9b0b1a'),
            new_name='bob@gmail.com',
            new_read_write_credentials=Credentials(
                token="123",
                refresh_token="456",
                token_uri="https://yahoo.googleapis.com/token",
                client_id="myId",
                client_secret="mySecret",
            ),
        )

        with self.assertRaisesRegex(ValueError, "ID .* is not a GPhotos config"):
            config_file.update_gphotos_config(request)

    def test_get_root_album_id(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = TestGPhotos\n'
                + 'read_write_token = test_token\n'
                + 'read_write_refresh_token = test_refresh_token\n'
                + 'read_write_client_id = test_client_id\n'
                + 'read_write_client_secret = test_client_secret\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1c]\n'
                + 'type = root_album\n'
                + 'client_id = 5f50c31e8a7d4b1c9c9b0b1b\n'
                + 'object_id = 5f50c31e8a7d4b1c9c9b0b1d\n'
            )

        config = ConfigFromFile(self.temp_file_path)
        root_album = config.get_root_album_id()

        self.assertEqual(str(root_album.client_id), "5f50c31e8a7d4b1c9c9b0b1b")
        self.assertEqual(str(root_album.object_id), "5f50c31e8a7d4b1c9c9b0b1d")

    def test_get_root_album_id__no_root_id_in_file(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = TestGPhotos\n'
                + 'read_write_token = test_token\n'
                + 'read_write_refresh_token = test_refresh_token\n'
                + 'read_write_client_id = test_client_id\n'
                + 'read_write_client_secret = test_client_secret\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
            )

        config = ConfigFromFile(self.temp_file_path)
        with self.assertRaisesRegex(ValueError, "Cannot find root album"):
            config.get_root_album_id()

    def test_set_root_album_id(self):
        with open(self.temp_file_path, 'w') as f:
            f.write(
                '[5f50c31e8a7d4b1c9c9b0b1a]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1b]\n'
                + 'type = gphotos_config\n'
                + 'name = TestGPhotos\n'
                + 'read_write_token = test_token\n'
                + 'read_write_refresh_token = test_refresh_token\n'
                + 'read_write_client_id = test_client_id\n'
                + 'read_write_client_secret = test_client_secret\n'
                + 'read_write_token_uri = https://oauth2.googleapis.com/token\n'
                + '\n'
                + '[5f50c31e8a7d4b1c9c9b0b1c]\n'
                + 'type = root_album\n'
                + 'client_id = 5f50c31e8a7d4b1c9c9b0b1b\n'
                + 'object_id = 5f50c31e8a7d4b1c9c9b0b1d\n'
            )

        new_album_id = AlbumId(
            client_id=ObjectId("5f50c31e8a7d4b1c9c9b0b1e"),
            object_id=ObjectId("5f50c31e8a7d4b1c9c9b0b1f"),
        )
        config = ConfigFromFile(self.temp_file_path)
        config.set_root_album_id(new_album_id)

        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertIn("5f50c31e8a7d4b1c9c9b0b1e", content)
            self.assertIn("5f50c31e8a7d4b1c9c9b0b1f", content)

    def assert_credentials_are_equal(self, creds1: Credentials, creds2: Credentials):
        self.assertEqual(creds1.token, creds2.token)
        self.assertEqual(creds1.refresh_token, creds2.refresh_token)
        self.assertEqual(creds1.token_uri, creds2.token_uri)
        self.assertEqual(creds1.client_id, creds2.client_id)
        self.assertEqual(creds1.client_secret, creds2.client_secret)
