import os
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from bson import ObjectId
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from pymongo import MongoClient
from typer.testing import CliRunner

from photos_drive.cli.app import build_app
from photos_drive.cli.shared.inputs import READ_WRITE_SCOPES
from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.testing.mock_mongo_client import (
    create_mock_mongo_client,
)


class TestAddCli(unittest.TestCase):
    def setUp(self):
        self.mongodb_client_id = ObjectId()
        self.gphotos_client_id = ObjectId()
        self.root_album_id = AlbumId(self.mongodb_client_id, ObjectId())

        # Test setup 5: build fake config file
        self.temp_file = tempfile.NamedTemporaryFile(delete=False)
        self.temp_file_path = self.temp_file.name
        self.temp_file.close()
        with open(self.temp_file_path, 'w') as f:
            f.write(
                f'[{self.mongodb_client_id}]\n'
                + 'type = mongodb_config\n'
                + 'name = TestMongoDB\n'
                + 'read_write_connection_string = mongodb://localhost:27017\n'
                + 'read_only_connection_string = mongodb://localhost:27016\n'
                + '\n'
                + f'[{self.gphotos_client_id}]\n'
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
                + f'client_id = {self.root_album_id.client_id}\n'
                + f'object_id = {self.root_album_id.object_id}\n'
            )

    def tearDown(self):
        patch.stopall()
        os.unlink(self.temp_file_path)

    def test_add_google_photos_account(self):
        # Test setup: mock getpass
        mock_get_pass = patch('getpass.getpass').start()
        mock_get_pass.side_effect = [
            'clientId1',
            'clientSecret1',
        ]

        # Test setup: mock InstalledAppFlow
        mock_iaf_1 = MagicMock()
        mock_iaf_1.credentials = Credentials(
            token="123",
            refresh_token="456",
            token_uri="google.com",
            client_id="clientId1",
            client_secret="clientSecret1",
            scopes=READ_WRITE_SCOPES,
        )
        mock_from_client_config = patch.object(
            InstalledAppFlow, 'from_client_config'
        ).start()
        mock_from_client_config.side_effect = [mock_iaf_1]

        # Act: run the cli
        runner = CliRunner()
        app = build_app()
        result = runner.invoke(
            app,
            ["config", "add", "photos-account", "--config-file", self.temp_file_path],
            input="bob@gmail.com\nGooglePhotos\n",
        )

        # Test assert: check on output
        self.assertEqual(
            result.output,
            'Enter name of your Photos account: '
            + 'Which type of account do you want to add?: \n'
            + ' 1 - GooglePhotos\n'
            + ' 2 - Cloudinary\n'
            + 'Enter option: '
            + 'Now, time to log into your Google account for read+write access\n\n'
            + 'Successfully added your Google Photos account to Photos store!\n',
        )
        self.assertEqual(result.exit_code, 0)

        # Test assert: check on config file
        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertIn('type = gphotos_config', content)
            self.assertIn('name = bob@gmail.com', content)
            self.assertIn('read_write_token = 123', content)
            self.assertIn('read_write_refresh_token = 456', content)
            self.assertIn('read_write_client_id = clientId1', content)
            self.assertIn('read_write_client_secret = clientSecret1', content)
            self.assertIn('read_write_token_uri = google.com', content)

    def test_add_cloudinary_account(self):
        mock_get_pass = patch('getpass.getpass').start()
        mock_get_pass.side_effect = [
            'api_key_123',
            'api_secret_456',
        ]
        patch(
            'photos_drive.cli.shared.inputs.CloudinaryClient.get_usage',
            return_value=MagicMock(),
        ).start()

        runner = CliRunner()
        app = build_app()
        result = runner.invoke(
            app,
            ["config", "add", "photos-account", "--config-file", self.temp_file_path],
            input="My Cloudinary\nCloudinary\ndemo_cloud\n6.0\n",
        )

        self.assertEqual(result.exit_code, 0, result.output)
        self.assertIn(
            'Successfully added your Cloudinary account to Photos store!',
            result.output,
        )

        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertIn('type = cloudinary_config', content)
            self.assertIn('name = My Cloudinary', content)
            self.assertIn('cloud_name = demo_cloud', content)
            self.assertIn('api_key = api_key_123', content)
            self.assertIn('api_secret = api_secret_456', content)
            self.assertIn('reserved_credits = 6.0', content)

    def test_add_mongodb(self):
        # Test setup: mock MongoClient
        mongodb_client = create_mock_mongo_client()
        patch.object(MongoClient, '__init__', return_value=None).start()
        patch.object(MongoClient, '__new__', return_value=mongodb_client).start()

        # Test setup: mock getpass
        mock_get_pass = patch('getpass.getpass').start()
        mock_get_pass.side_effect = [
            'mongodb://localhost:8080',
            'mongodb://localhost:9090',
        ]

        # Act: run the cli
        runner = CliRunner()
        app = build_app()
        result = runner.invoke(
            app,
            ["config", "add", "metadata-maps-db", "--config-file", self.temp_file_path],
            input="bob@gmail.com\nMongoDB\n",
        )

        # Test assert: check on output
        self.assertEqual(
            result.output,
            'Enter name of your database: '
            + 'Which type of database do you want to add?: \n'
            + ' 1 - MongoDB\n'
            + 'Enter option: '
            + 'Successfully added your Mongo DB account to Metadata / Maps store!\n',
        )
        self.assertEqual(result.exit_code, 0)

        # Test assert: check on config file
        with open(self.temp_file_path, 'r') as f:
            content = f.read()
            self.assertIn('type = mongodb_config', content)
            self.assertIn('name = bob@gmail.com', content)
            self.assertIn(
                'read_write_connection_string = mongodb://localhost:8080', content
            )
            self.assertIn(
                'read_only_connection_string = mongodb://localhost:9090', content
            )
