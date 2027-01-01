import hashlib
import os
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from PIL import Image
import requests_mock

from photos_drive.shared.core.storage.cloudinary.client import (
    BYTES_PER_GIB,
    CloudinaryClient,
    parse_cloudinary_media_item_id,
    sign_cloudinary_upload_params,
)


class TestCloudinaryClient(unittest.TestCase):
    def setUp(self):
        self.client = CloudinaryClient(
            name="My Cloudinary",
            cloud_name="demo_cloud",
            api_key="my_api_key",
            api_secret="my_api_secret",
            reserved_credits=5.0,
        )

    def test_sign_cloudinary_upload_params(self):
        params = {
            "timestamp": 1700000000,
            "public_id": "pd_abc123",
            "type": "authenticated",
            "file": "ignored",
            "api_key": "ignored",
            "empty": "",
            "none_val": None,
        }
        expected_str = (
            "public_id=pd_abc123&timestamp=1700000000&type=authenticated"
            "my_api_secret"
        )
        expected_sig = hashlib.sha256(expected_str.encode("utf-8")).hexdigest()
        self.assertEqual(
            sign_cloudinary_upload_params(params, "my_api_secret"), expected_sig
        )

    def test_parse_cloudinary_media_item_id(self):
        self.assertEqual(
            parse_cloudinary_media_item_id("image:pd_123"), ("image", "pd_123")
        )
        self.assertEqual(
            parse_cloudinary_media_item_id("video:pd_456"), ("video", "pd_456")
        )
        with self.assertRaises(ValueError):
            parse_cloudinary_media_item_id("no_colon")
        with self.assertRaises(ValueError):
            parse_cloudinary_media_item_id("raw:pd_789")
        with self.assertRaises(ValueError):
            parse_cloudinary_media_item_id("image:")

    def test_get_usage_and_storage_quota_uses_reserved_credits(self):
        with requests_mock.Mocker() as m:
            m.get(
                "https://api.cloudinary.com/v1_1/demo_cloud/usage",
                json={
                    "storage": {"usage": 2 * BYTES_PER_GIB, "credits_usage": 2.0},
                    "bandwidth": {"usage": 100, "credits_usage": 0.5},
                    "transformations": {"usage": 100, "credits_usage": 0.5},
                    "credits": {"usage": 3.0, "limit": 25.0},
                },
            )
            usage = self.client.get_usage()
            self.assertEqual(usage.storage_bytes, 2 * BYTES_PER_GIB)
            self.assertEqual(usage.credits_limit, 25.0)

            quota = self.client.get_storage_quota()
            # Reserve 5 credits (since 0.5 + 0.5 < 5.0) -> safe limit = 20 GiB
            self.assertEqual(quota.limit, 20 * BYTES_PER_GIB)
            self.assertEqual(quota.usage, 2 * BYTES_PER_GIB)

    def test_get_storage_quota_accounts_for_high_bandwidth_and_transforms(self):
        with requests_mock.Mocker() as m:
            m.get(
                "https://api.cloudinary.com/v1_1/demo_cloud/usage",
                json={
                    "storage": {"usage": 1 * BYTES_PER_GIB, "credits_usage": 1.0},
                    "bandwidth": {"usage": 5 * BYTES_PER_GIB, "credits_usage": 5.0},
                    "transformations": {"usage": 3000, "credits_usage": 3.0},
                    "credits": {"usage": 9.0, "limit": 25.0},
                },
            )
            quota = self.client.get_storage_quota()
            # Non-storage credits = 8.0 > 5.0 reserve -> safe limit = 17 GiB
            self.assertEqual(quota.limit, 17 * BYTES_PER_GIB)
            self.assertEqual(quota.usage, 1 * BYTES_PER_GIB)

    def test_upload_media_compresses_and_uploads_image(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            src_path = os.path.join(tmpdir, "photo.png")
            Image.new("RGBA", (3000, 2000), (10, 20, 30, 255)).save(src_path)

            with requests_mock.Mocker() as m:
                m.post(
                    "https://api.cloudinary.com/v1_1/demo_cloud/image/upload",
                    json={"public_id": "pd_uploaded123", "resource_type": "image"},
                )
                media_id = self.client.upload_media(src_path, "photo.png", "image/png")

                self.assertEqual(media_id, "image:pd_uploaded123")
                self.assertEqual(m.call_count, 1)

    def test_list_all_media_item_ids_paginates_images_and_videos(self):
        img_url = (
            "https://api.cloudinary.com/v1_1/demo_cloud/resources/image/authenticated"
        )
        vid_url = (
            "https://api.cloudinary.com/v1_1/demo_cloud/resources/video/authenticated"
        )
        with requests_mock.Mocker() as m:
            m.get(
                img_url,
                [
                    {
                        "json": {
                            "resources": [{"public_id": "pd_img1"}],
                            "next_cursor": "cursor_2",
                        }
                    },
                    {
                        "json": {
                            "resources": [{"public_id": "pd_img2"}],
                        }
                    },
                ],
            )
            m.get(
                vid_url,
                json={"resources": [{"public_id": "pd_vid1"}]},
            )

            all_ids = self.client.list_all_media_item_ids()
            self.assertEqual(
                all_ids, ["image:pd_img1", "image:pd_img2", "video:pd_vid1"]
            )

    def test_delete_or_trash_media_items_batches_by_resource_type(self):
        image_ids = [f"image:pd_img_{i}" for i in range(105)]
        video_ids = ["video:pd_vid_1"]

        img_url = (
            "https://api.cloudinary.com/v1_1/demo_cloud/resources/image/authenticated"
        )
        vid_url = (
            "https://api.cloudinary.com/v1_1/demo_cloud/resources/video/authenticated"
        )
        with requests_mock.Mocker() as m:
            m.delete(img_url, json={"deleted": {}})
            m.delete(vid_url, json={"deleted": {}})

            self.client.delete_media_items(image_ids + video_ids)

            # 105 images -> 2 DELETE calls (100 + 5); 1 video -> 1 DELETE call
            self.assertEqual(m.call_count, 3)
            self.assertEqual(len(m.request_history[0].json()["public_ids"]), 100)
            self.assertEqual(len(m.request_history[1].json()["public_ids"]), 5)
            self.assertEqual(
                m.request_history[2].json(),
                {"public_ids": ["pd_vid_1"], "invalidate": True},
            )

    def test_upload_media_video_uses_video_endpoint(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            src_path = os.path.join(tmpdir, "clip.mp4")
            with open(src_path, "wb") as f:
                f.write(b"fake mp4 data")

            with patch("shutil.which", return_value=None), requests_mock.Mocker() as m:
                m.post(
                    "https://api.cloudinary.com/v1_1/demo_cloud/video/upload",
                    json={"public_id": "pd_vid999", "resource_type": "video"},
                )
                media_id = self.client.upload_media(src_path, "clip.mp4", "video/mp4")
                self.assertEqual(media_id, "video:pd_vid999")

    def test_metadata_accessors(self):
        self.assertEqual(self.client.name(), "My Cloudinary")
        self.assertEqual(self.client.cloud_name(), "demo_cloud")
        self.assertEqual(self.client.reserved_credits(), 5.0)

        # No-op on empty delete list
        mock_session = MagicMock()
        c = CloudinaryClient("n", "c", "k", "s", session=mock_session)
        c.delete_media_items([])
        mock_session.delete.assert_not_called()
