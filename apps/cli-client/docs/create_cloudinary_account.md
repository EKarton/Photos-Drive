# Creating a Cloudinary Account for Photos Drive

Cloudinary's Free plan gives you **25 monthly credits** (no credit card required), shared across storage (1 GB = 1 credit), viewing bandwidth (1 GB = 1 credit), and transformations (1,000 transforms = 1 credit).

Photos Drive automatically:
- Uploads all assets as **`authenticated`** (private and not discoverable on the internet), served only through **signed delivery URLs** computed locally in `apps/web-api`.
- **Compresses photos** (up to 2560px JPEG, <= 10 MB) and **transcodes videos** (H.264/AAC MP4 via `ffmpeg`, <= 100 MB) before uploading so free-tier accounts hold tens of thousands of photos.
- Reserves a configurable credit buffer (default **5 credits**, leaving ~20 GiB for storage on the free tier) so viewing bandwidth does not exceed the 25-credit cap.
- **Permanently deletes** orphaned assets during `photos_drive_cli clean` and `teardown`, immediately freeing storage credits.

## Setup Steps

1. Sign up for a free Cloudinary account at <https://cloudinary.com/users/register_free> (no credit card required).
2. In the Cloudinary Console, navigate to **Settings → API Keys** (or the **Programmable Media Dashboard**).
3. Copy the following three values:
   - **Cloud Name**
   - **API Key**
   - **API Secret**
4. *(Recommended for videos)* Install `ffmpeg` so the CLI can compress videos before uploading:
   ```bash
   brew install ffmpeg
   ```
5. Register the account in Photos Drive during `photos_drive_cli config init` or later via:
   ```bash
   photos_drive_cli config add photos-account --config-mongodb="<YOUR_CONNECTION_STRING>"
   ```
   Choose `Cloudinary` when prompted for the account type, enter your Cloud Name, API Key, API Secret, and desired reserved credits (press Enter for the default `5.0`).
