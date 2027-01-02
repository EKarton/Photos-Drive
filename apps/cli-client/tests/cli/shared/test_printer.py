from datetime import datetime, timezone
from io import StringIO
import unittest
from unittest.mock import patch

from bson import ObjectId

from photos_drive.backup.diffs import Diff
from photos_drive.backup.processed_diffs import ProcessedDiff
from photos_drive.clean.clean_system import ItemsToDelete
from photos_drive.cli.shared.printer import (
    pretty_print_diffs,
    pretty_print_items_to_delete,
    pretty_print_processed_diffs,
)
from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.media_items.gps_location import GpsLocation
from photos_drive.shared.core.media_items.media_item_id import MediaItemId
from photos_drive.shared.core.storage.repository.base import StorageMediaItemKey
from photos_drive.shared.features.llm.models.testing.fake_image_captions import (
    FAKE_CAPTIONS,
)
from photos_drive.shared.features.llm.models.testing.fake_image_embedder import (
    FAKE_EMBEDDING,
)
from photos_drive.shared.features.llm.vector_stores.base_vector_store import (
    MediaItemEmbeddingId,
)

MOCK_DATE_TAKEN = datetime(2025, 6, 6, 14, 30, 0, tzinfo=timezone.utc)


class TestPrettyPrintProcessedDiffs(unittest.TestCase):

    @patch('sys.stdout', new_callable=StringIO)
    def test_pretty_print_processed_diffs(self, mock_stdout):
        processed_diffs = [
            ProcessedDiff(
                modifier='+',
                file_path='Test/file1.jpg',
                album_name='Test',
                file_name="file1.png",
                file_hash=b'hash1',
                location=None,
                file_size=1000,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                mime_type='image/jpeg',
                captions=FAKE_CAPTIONS,
                embedding=FAKE_EMBEDDING,
            ),
            ProcessedDiff(
                modifier='-',
                file_path='Test/file2.png',
                album_name='Test',
                file_name="file2.png",
                file_hash=b'hash2',
                location=GpsLocation(latitude=40, longitude=100),
                file_size=2000,
                width=100,
                height=200,
                date_taken=MOCK_DATE_TAKEN,
                mime_type='image/png',
                captions=FAKE_CAPTIONS,
                embedding=FAKE_EMBEDDING,
            ),
        ]

        pretty_print_processed_diffs(processed_diffs)

        output = mock_stdout.getvalue()
        self.assertIn('file1.jpg', output)
        self.assertIn('file2.png', output)
        self.assertIn('40, 100', output)
        self.assertIn('Number of media items to add: 1', output)
        self.assertIn('Number of media items to delete: 1', output)


class TestPrettyPrintDiffs(unittest.TestCase):

    @patch('sys.stdout', new_callable=StringIO)
    def test_pretty_print_diffs(self, mock_stdout):
        diffs = [Diff('+', 'file1.jpg'), Diff('-', 'file2.png')]

        pretty_print_diffs(diffs)

        output = mock_stdout.getvalue()
        self.assertIn('file1.jpg', output)
        self.assertIn('file2.png', output)
        self.assertIn('Number of media items to add: 1', output)
        self.assertIn('Number of media items to delete: 1', output)


class TestPrettyPrintItemsToDelete(unittest.TestCase):

    @patch('sys.stdout', new_callable=StringIO)
    def test_pretty_print_items_to_delete(self, mock_stdout):
        album_id = AlbumId(ObjectId(), ObjectId())
        media_item_id = MediaItemId(ObjectId(), ObjectId())
        map_cell_media_item_id = MediaItemId(ObjectId(), ObjectId())
        embedding_id = MediaItemEmbeddingId(ObjectId(), ObjectId())
        gphotos_key = StorageMediaItemKey(ObjectId(), 'gphoto-123')

        pretty_print_items_to_delete(
            ItemsToDelete(
                album_ids_to_delete={album_id},
                media_item_ids_to_delete={media_item_id},
                gphotos_media_item_ids_to_delete={gphotos_key},
                map_cell_media_item_ids_to_delete={map_cell_media_item_id},
                embedding_ids_to_delete={embedding_id},
            )
        )

        output = mock_stdout.getvalue()
        self.assertIn('Albums to delete: 1', output)
        self.assertIn('Media Items to delete: 1', output)
        self.assertIn('Map Cells (Media Items) to delete: 1', output)
        self.assertIn('Vector Embeddings to delete: 1', output)
        self.assertIn('GPhotos Media Items to delete: 1', output)
        self.assertIn(str(map_cell_media_item_id.object_id), output)
        self.assertIn(str(embedding_id.object_id), output)
