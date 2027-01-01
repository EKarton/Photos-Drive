from dataclasses import dataclass
import logging
import os
import shutil
import subprocess
import tempfile
from typing import Literal

from PIL import Image, ImageOps
import pillow_heif

logger = logging.getLogger(__name__)

pillow_heif.register_heif_opener()

MAX_CLOUDINARY_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB free-tier image upload cap
MAX_CLOUDINARY_IMAGE_PIXELS = 25_000_000  # 25 MP free-tier image cap
MAX_CLOUDINARY_IMAGE_DIMENSION = 2560
MAX_CLOUDINARY_VIDEO_BYTES = 100 * 1024 * 1024  # 100 MB free-tier video upload cap

IMAGE_QUALITY_STEPS = (85, 75, 65, 55, 45, 35)
VIDEO_ENCODE_PROFILES = (
    # (max_dimension, crf, audio_bitrate)
    (1080, 28, "128k"),
    (720, 32, "96k"),
    (480, 36, "64k"),
)


@dataclass(frozen=True)
class CompressedMedia:
    """Represents a prepared media file ready for upload to Cloudinary."""

    file_path: str
    mime_type: str
    resource_type: Literal["image", "video"]
    is_temp_file: bool

    def cleanup(self) -> None:
        if self.is_temp_file and os.path.exists(self.file_path):
            try:
                os.remove(self.file_path)
            except OSError as exc:
                logger.warning(
                    "Failed to remove temporary compressed file %s: %s",
                    self.file_path,
                    exc,
                )


def prepare_media_for_cloudinary(file_path: str, mime_type: str) -> CompressedMedia:
    """Compresses an image or video file for upload to Cloudinary."""
    if mime_type.startswith("video/"):
        return compress_video_for_cloudinary(file_path)
    return compress_image_for_cloudinary(file_path)


def compress_image_for_cloudinary(file_path: str) -> CompressedMedia:
    """
    Compresses and resizes an image for web viewing on Cloudinary.

    Applies EXIF orientation, caps the longest edge to 2560px (and <= 25 MP),
    and encodes as optimized JPEG under Cloudinary's 10 MB image cap.
    """
    temp_path = _create_temp_file(prefix="pd_cld_img_", suffix=".jpg")

    try:
        with Image.open(file_path) as raw_img:
            img = _normalize_image_to_rgb(raw_img)
            img = _resize_image_within_limits(img)
            _save_jpeg_under_size_limit(img, file_path, temp_path)

        return CompressedMedia(
            file_path=temp_path,
            mime_type="image/jpeg",
            resource_type="image",
            is_temp_file=True,
        )
    except Exception:
        _remove_if_exists(temp_path)
        raise


def _normalize_image_to_rgb(raw_img: Image.Image) -> Image.Image:
    img = ImageOps.exif_transpose(raw_img)
    if img.mode in ("RGBA", "LA", "P"):
        background = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        background.paste(rgba, mask=rgba.split()[-1])
        return background
    if img.mode != "RGB":
        return img.convert("RGB")
    return img


def _resize_image_within_limits(img: Image.Image) -> Image.Image:
    width, height = img.size
    longest_edge = max(width, height)
    if longest_edge > MAX_CLOUDINARY_IMAGE_DIMENSION:
        scale = MAX_CLOUDINARY_IMAGE_DIMENSION / float(longest_edge)
        img = img.resize(
            (max(1, int(width * scale)), max(1, int(height * scale))),
            Image.Resampling.LANCZOS,
        )

    # Enforce Cloudinary's 25 MP limit defensively
    width, height = img.size
    if width * height > MAX_CLOUDINARY_IMAGE_PIXELS:
        scale = (MAX_CLOUDINARY_IMAGE_PIXELS / float(width * height)) ** 0.5
        img = img.resize(
            (max(1, int(width * scale)), max(1, int(height * scale))),
            Image.Resampling.LANCZOS,
        )

    return img


def _save_jpeg_under_size_limit(
    img: Image.Image, source_path: str, output_path: str
) -> None:
    for quality in IMAGE_QUALITY_STEPS:
        img.save(output_path, format="JPEG", quality=quality, optimize=True)
        if os.path.getsize(output_path) <= MAX_CLOUDINARY_IMAGE_BYTES:
            return

    # Final downscale pass if still over 10 MB
    img.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    img.save(output_path, format="JPEG", quality=45, optimize=True)
    if os.path.getsize(output_path) > MAX_CLOUDINARY_IMAGE_BYTES:
        raise ValueError(
            f"Compressed image {source_path} still exceeds Cloudinary's "
            f"10 MB limit ({os.path.getsize(output_path)} bytes)"
        )


def compress_video_for_cloudinary(file_path: str) -> CompressedMedia:
    """
    Compresses and transcodes a video to web-streamable H.264/AAC MP4 for Cloudinary.

    Uses ffmpeg to produce a browser-playable MP4 with `+faststart` under
    Cloudinary's 100 MB video upload limit. Falls back to the original file if
    ffmpeg is not installed and the file is already <= 100 MB.
    """
    ffmpeg_path = shutil.which("ffmpeg")
    if not ffmpeg_path:
        return _handle_missing_ffmpeg(file_path)

    temp_path = _create_temp_file(prefix="pd_cld_vid_", suffix=".mp4")

    try:
        for max_dim, crf, audio_bitrate in VIDEO_ENCODE_PROFILES:
            _transcode_video_profile(
                ffmpeg_path=ffmpeg_path,
                source_path=file_path,
                output_path=temp_path,
                max_dim=max_dim,
                crf=crf,
                audio_bitrate=audio_bitrate,
            )
            if os.path.getsize(temp_path) <= MAX_CLOUDINARY_VIDEO_BYTES:
                return CompressedMedia(
                    file_path=temp_path,
                    mime_type="video/mp4",
                    resource_type="video",
                    is_temp_file=True,
                )

        raise ValueError(
            f"Compressed video {file_path} still exceeds Cloudinary's "
            f"100 MB limit ({os.path.getsize(temp_path)} bytes)"
        )
    except Exception:
        _remove_if_exists(temp_path)
        raise


def _handle_missing_ffmpeg(file_path: str) -> CompressedMedia:
    file_size = os.path.getsize(file_path)
    if file_size > MAX_CLOUDINARY_VIDEO_BYTES:
        raise RuntimeError(
            f"Video {file_path} is {file_size} bytes (> 100 MB Cloudinary limit) "
            "and ffmpeg is not installed. Please install ffmpeg to compress videos."
        )
    logger.warning(
        "ffmpeg is not installed; uploading video %s without compression.",
        file_path,
    )
    return CompressedMedia(
        file_path=file_path,
        mime_type="video/mp4",
        resource_type="video",
        is_temp_file=False,
    )


def _transcode_video_profile(
    ffmpeg_path: str,
    source_path: str,
    output_path: str,
    max_dim: int,
    crf: int,
    audio_bitrate: str,
) -> None:
    cmd = _build_ffmpeg_command(
        ffmpeg_path=ffmpeg_path,
        source_path=source_path,
        output_path=output_path,
        max_dim=max_dim,
        crf=crf,
        audio_bitrate=audio_bitrate,
    )
    result = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if result.returncode != 0:
        stderr_text = result.stderr.decode("utf-8", errors="replace")
        raise RuntimeError(
            f"ffmpeg failed while compressing {source_path}: {stderr_text}"
        )


def _build_ffmpeg_command(
    ffmpeg_path: str,
    source_path: str,
    output_path: str,
    max_dim: int,
    crf: int,
    audio_bitrate: str,
) -> list[str]:
    scale_filter = (
        f"scale='min({max_dim},iw)':'min({max_dim},ih)'"
        ":force_original_aspect_ratio=decrease"
        ":force_divisible_by=2"
    )
    return [
        ffmpeg_path,
        "-y",
        "-i",
        source_path,
        "-vf",
        scale_filter,
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        str(crf),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        audio_bitrate,
        "-movflags",
        "+faststart",
        output_path,
    ]


def _create_temp_file(prefix: str, suffix: str) -> str:
    fd, temp_path = tempfile.mkstemp(prefix=prefix, suffix=suffix)
    os.close(fd)
    return temp_path


def _remove_if_exists(path: str) -> None:
    if os.path.exists(path):
        os.remove(path)
