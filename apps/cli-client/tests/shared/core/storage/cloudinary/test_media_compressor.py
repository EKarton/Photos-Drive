import os
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from PIL import Image

from photos_drive.shared.core.storage.cloudinary.media_compressor import (
    MAX_CLOUDINARY_IMAGE_BYTES,
    MAX_CLOUDINARY_IMAGE_DIMENSION,
    MAX_CLOUDINARY_VIDEO_BYTES,
    compress_image_for_cloudinary,
    compress_video_for_cloudinary,
    prepare_media_for_cloudinary,
)


class TestCloudinaryMediaCompressor(unittest.TestCase):
    def test_compress_image_resizes_and_converts_to_jpeg(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            src_path = os.path.join(tmpdir, "large.png")
            Image.new("RGBA", (4000, 3000), (255, 0, 0, 128)).save(src_path)

            compressed = compress_image_for_cloudinary(src_path)
            try:
                self.assertTrue(compressed.is_temp_file)
                self.assertEqual(compressed.mime_type, "image/jpeg")
                self.assertEqual(compressed.resource_type, "image")
                self.assertLessEqual(
                    os.path.getsize(compressed.file_path), MAX_CLOUDINARY_IMAGE_BYTES
                )
                with Image.open(compressed.file_path) as out_img:
                    self.assertLessEqual(
                        max(out_img.size), MAX_CLOUDINARY_IMAGE_DIMENSION
                    )
                    self.assertEqual(out_img.size, (2560, 1920))
            finally:
                compressed.cleanup()

            self.assertFalse(os.path.exists(compressed.file_path))

    def test_compress_video_with_ffmpeg(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            src_path = os.path.join(tmpdir, "clip.mov")
            with open(src_path, "wb") as f:
                f.write(b"raw video bytes")

            def fake_ffmpeg(cmd, **kwargs):
                out_path = cmd[-1]
                with open(out_path, "wb") as out:
                    out.write(b"compressed mp4")
                return MagicMock(returncode=0, stderr=b"")

            with (
                patch("shutil.which", return_value="/usr/bin/ffmpeg"),
                patch("subprocess.run", side_effect=fake_ffmpeg) as mock_run,
            ):
                compressed = compress_video_for_cloudinary(src_path)
                try:
                    self.assertTrue(compressed.is_temp_file)
                    self.assertEqual(compressed.mime_type, "video/mp4")
                    self.assertEqual(compressed.resource_type, "video")
                    self.assertIn("+faststart", mock_run.call_args[0][0])
                finally:
                    compressed.cleanup()

                self.assertFalse(os.path.exists(compressed.file_path))

    def test_compress_video_without_ffmpeg_allows_small_video(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            src_path = os.path.join(tmpdir, "small.mp4")
            with open(src_path, "wb") as f:
                f.write(b"small video")

            with patch("shutil.which", return_value=None):
                compressed = prepare_media_for_cloudinary(src_path, "video/mp4")
                self.assertFalse(compressed.is_temp_file)
                self.assertEqual(compressed.file_path, src_path)
                compressed.cleanup()
                self.assertTrue(os.path.exists(src_path))

    def test_compress_video_without_ffmpeg_rejects_oversized_video(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            src_path = os.path.join(tmpdir, "huge.mov")
            with open(src_path, "wb") as f:
                f.write(b"x")

            with (
                patch("shutil.which", return_value=None),
                patch("os.path.getsize", return_value=MAX_CLOUDINARY_VIDEO_BYTES + 1),
            ):
                with self.assertRaises(RuntimeError):
                    compress_video_for_cloudinary(src_path)

    def test_compress_video_ffmpeg_failure_cleans_up_temp_file(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            src_path = os.path.join(tmpdir, "bad.mov")
            with open(src_path, "wb") as f:
                f.write(b"bad")

            with (
                patch("shutil.which", return_value="/usr/bin/ffmpeg"),
                patch(
                    "subprocess.run",
                    return_value=MagicMock(returncode=1, stderr=b"invalid input"),
                ),
            ):
                with self.assertRaises(RuntimeError):
                    compress_video_for_cloudinary(src_path)
