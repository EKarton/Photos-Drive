---
name: photos-drive
description: Browse and search the user's Photos Drive library by natural-language description, album, date range, or GPS location, and visually inspect or display returned photos. Use whenever the user asks to find, search, list, or inspect photos or albums in Photos Drive.
---

# Photos Drive

Use the Photos Drive MCP server tools (`sign_in`, `auth_status`, `sign_out`,
`list_albums`, `get_album_details`, `search_photos`, `search_photos_by_text`,
`get_photo_details`, `get_photo_image`) to answer photo and album queries.

## Authentication Flow

- Authentication uses a short-lived in-memory Google Sign-In session (PKCE). No
  refresh tokens or vault credentials are stored on disk, and sessions expire
  automatically.
- If a tool reports that sign-in is required, show the returned sign-in URL to
  the user clearly and ask them to complete Google Sign-In in their browser.
- Do not retry in a tight loop while waiting for the user. Once the user
  confirms they signed in, retry their original request.

## Choosing the Right Search Tool & Displaying Thumbnails

- **Visual / semantic queries** (e.g. _"sunset at the beach"_, _"ramen"_, _"dog
  in the snow"_): call `search_photos_by_text`. The MCP server computes the
  768-dim CLIP text embedding locally, runs vector search against the Web API,
  and automatically returns resized thumbnail `image` blocks for the top matches
  (listed in `inlinedImages` in the JSON payload).
- **Album / date / location queries** (e.g. _"photos from my Japan album"_,
  _"photos from May 2025"_, _"photos near Tokyo"_):
  1. Call `list_albums` (start with `parentAlbumId: "root"`) if you need to
     resolve an album name to an `albumId`.
  2. Call `search_photos` with `albumId`, `includeSubAlbums: true`,
     `earliest`/`latest`, and/or `latitude`/`longitude`/`rangeMeters`.
- **Combined visual + album/location queries**: first narrow down candidates
  with `search_photos` (pass `includeImages: false` for the intermediate ID
  lookup) to get `withinMediaItemIds`, then pass those IDs to
  `search_photos_by_text`.
- **Displaying thumbnails directly to the user**:
  - Always show the returned thumbnail images directly in your reply so the user
    can see the photos right in the chat.
  - When your host offloads MCP `image` blocks to local files inside the
    conversation directory (e.g. `media_0.jpg`, `media_1.jpg`, matching
    `inlinedImages[0]`, `inlinedImages[1]`, ...), embed them inline in markdown
    as `![fileName](/absolute/path/to/media_0.jpg)`.
  - Call `get_photo_image` (default `800×800`) if the user wants to view
    additional photos beyond the initial thumbnails or see a higher-resolution
    copy.
