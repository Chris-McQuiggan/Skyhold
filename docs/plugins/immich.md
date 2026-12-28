# Immich Plugin

The canonical requirements are in [the design](../skyhold.md#81-ambient-view); this document
adds provider-specific detail. Keep shared capability contracts provider-neutral; put only this
provider's behaviour here.

## Purpose

[Immich](https://immich.app/) is the household's self-hosted photo library. This plugin makes it
the provider of the `photos` capability ([catalog](../architecture/capabilities.md)), so that:

- the ambient view's Photos element shows a slow slideshow from a chosen album, folder, person,
  tag or favourites;
- the Photos widget can browse the library and show everything Immich knows about a photo: when
  and where it was taken, who is in it, its tags, albums, description and camera details;
- photos and videos can be shown and the slideshow controlled over MQTT (and voice, once it is opened to it).

The Photos element and widget are native T1 UI (design 3.3) bound to `photos`, not to Immich.
Another photo provider could replace this plugin without changing them. Immich-specific
behaviour, such as its API, folders view and API key permissions, stays in this document; the
shared contract is the [`photos` schema](../../packages/sdk/src/photos.ts).

## Status

Built (v1); see [Implementation notes](#implementation-notes). Scope decisions: a map with
background tiles is vx (v1 lists places, see [Places](#places)); browsing keeps its place for
resuming while the slideshow is a glance; photos of children rely on a dedicated hub user and shared
albums, with no extra filter.

## Manifest summary

| Field             | Value                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------- |
| Kinds             | `datasource`                                                                              |
| Provides          | `photos` (state, the queries in the schema, and media)                                    |
| Consumes          | None                                                                                      |
| Command requests  | None. The plugin is read-only; the `photos.*` commands are core commands                  |
| Network           | The configured Immich server URL only                                                     |
| Storage           | Yes: a size-capped image cache so the slideshow keeps running while Immich is unreachable |
| Runtime libraries | None. The SDK's REST client against the Immich REST API; no Immich SDK package            |

The official `@immich/sdk` package is generated from the same OpenAPI document, but the plugin
uses about fifteen endpoints. Hand-written request functions and types avoid a runtime dependency
(design section 11). Tests check them against the pinned OpenAPI document.

## Responsibilities

| Concern                                                      | Owner                                     |
| ------------------------------------------------------------ | ----------------------------------------- |
| Talking to Immich, mapping its data to the `photos` schema   | This plugin                               |
| Image cache for offline slideshow                            | This plugin                               |
| Slideshow deck order, position, pairing, pause and overrides | Core photos service (authoritative state) |
| Element and widget rendering                                 | T1 Photos element and widget in `apps/ui` |
| `photos.*` commands and their exposure                       | Core command registry (design 4.1)        |

The core owns the slideshow so that MQTT commands such as `photos.next` act on authoritative
state, and so that a provider restart does not reset the cycle.

## User experience

### Ambient slideshow

```text
+--------------------------------------------+
|                                            |
|            (photo, cross-fading)           |
|                                            |
|  Lake District · August 2024               |  caption, small, optional
+--------------------------------------------+
```

- **Source.** The element's settings choose what it shows: one or more albums, folders, people
  or tags, the favourites, or "on this day" memories. Several sources combine as a union. The
  choices come from the provider's `sources`, so the settings screen shows real names with a
  cover.
- **Order.** Shuffled without repeats until every item in the source has been shown, then
  reshuffled. The hourly deck reload keeps the cycle: removed items leave it, and new items join
  it at random among those not shown yet. Alternatively newest first, or by date taken.
- **Timing.** Each photo stays for a configurable interval (default 30 seconds) and cross-fades
  in about 2 seconds. The next photo is loaded and decoded before the fade starts, so the
  element never shows a partly loaded image.
- **Fit.** A photo fills the element (crop to cover) when its shape is close to the element's.
  The crop keeps faces in view using the asset's `focus` boxes. A photo whose shape differs
  greatly is shown whole over a blurred, dimmed copy of itself, unless it can be paired.
- **Pairing.** When the element is landscape and the photo is portrait, the slideshow shows two
  portrait photos side by side; when the element is portrait and the photo landscape, two
  landscape photos stacked. The partner is the next matching photo in the deck taken within a day
  of the first (same event), otherwise the next matching photo within the following 20, otherwise
  none. Both count as shown. The pair cross-fades as one. On by default.
- **Caption.** Optional (on by default): place and month, for example "Lake District · August
  2024", formatted with `Intl`. A pair shows one caption when both share a place and month, and
  none otherwise. No people's names in the ambient view by default (see [Privacy](#privacy)).
- **Live photos and video.** A live photo plays its motion clip once, muted, when it appears (on
  by default). Videos are skipped unless **Include videos** is on (default off); then a video up
  to 60 seconds plays once, muted, and longer ones are skipped. Archived, hidden, locked and
  trashed assets are never shown.
- **Tap.** Tapping the element opens the Photos widget on the photo being shown (design 4.2).
- **Night.** The element follows the theme's night dimming (design 8.1). An option pauses the
  slideshow at night or while the display is dimmed.

### Photos widget: browse

```text
+--------------------------------------------------------------+
| Photos  [Timeline] Albums People Places Tags Folders [Search] |
+--------------------------------------------------------------+
| November 2026                                                |
| [ ][ ][ ][ ][ ][ ]                                            |
| October 2026                                                 |
| [ ][ ][ ][ ][ ][ ]   ...                                      |
+--------------------------------------------------------------+
```

- **Timeline:** everything by month, newest first, with a scrubber to jump to a year and month.
- **Albums, People, Tags, Folders:** cards with a cover and count; tapping one shows its photos.
  Hierarchical tags (`Holidays/2024`) and folders are shown as trees.
- **Places:** see [Places](#places).
- **Favourites** and **On this day** as quick filters.
- **Search:** by date range, place, person, tag and camera. When Immich has smart search enabled,
  also by description ("beach at sunset"); the option is hidden otherwise.
- Thumbnails load as they scroll into view. Touch targets follow the reach-zone sizes (ADR-015).
  Videos show their duration on the thumbnail.
- **Slideshow:** any list (an album, a person, a place, a month, a search) plays as a slideshow
  inside the widget, with Previous, Pause and Next at the bottom; tapping a photo opens it in the
  widget. It uses the default slideshow settings and does not change the ambient element. The
  core runs it like an element's, keyed by the widget (`widgets.slideshows.<widgetId>`), while
  the widget's snapshot says `view: "slideshow"`; `photos.*` commands reach it only when they
  name it, so MQTT keeps controlling the ambient element.
- **Show on the photo frame:** a list of one or more whole sources (album, person, tag, folder,
  favourites, on this day) can become the ambient element's sources (`photos.configure`), with a
  choice when the layouts have several Photos elements. It finds every Photos element in the saved
  layouts, also while the widget covers the ambient layout (whose elements are then not open), and
  the new sources apply when the element shows again. Edit mode keeps the full element
  settings. An element with nothing to show says where to choose its photos.

### Photos widget: photo detail

```text
+----------------------------+----------------------------------+
|                            | Sat 17 Aug 2024, 14:32 (BST)     |
|      (photo or video,      | Keswick, Cumbria, United Kingdom |
|       swipe or arrows,     | 54.60° N, 3.13° W                |
|       pinch to zoom)       | People: (Alex) (Sam) (Gran)      |
|                            | Tags: Holidays/2024, Lakes       |
|                            | Albums: Summer 2024              |
|                            | "Picnic by the lake"             |
|                            | Pixel 8 · f/1.7 · 1/500 s        |
+----------------------------+----------------------------------+
```

- **The photo fills the widget by default.** **Details** at the bottom shows the information below
  it (the photo shrinks to share the space) and stays on while stepping through the list; it is
  not part of the resume snapshot.
- **When:** date and time taken in the photo's own time zone where known, formatted with Temporal
  and `Intl` (ADR-007), with the zone shown when it differs from the hub's.
- **Where:** city, region and country, and coordinates as text. A map is vx scope.
- **Who:** named people with their face thumbnails; tapping a person shows their photos. Unnamed
  faces are not listed.
- **Tags, albums, description, rating and favourite state**, as Immich records them.
- **Camera:** make and model, lens, aperture, shutter speed, ISO and focal length, collapsed by
  default.
- **Video:** plays with standard controls and sound. While it plays it feeds the core media
  session (design 4.6) and holds the view. A live photo plays its motion on press and hold, or
  with a play button.
- Arrows and swipe move through the current list (swipe is never the only way; design 8). Pinch
  or double-tap zooms, loading the full-size image only when zoomed in.
- In portrait the information panel sits under the photo; layout uses logical CSS properties.

### Places

A list grouped by country, then region, then city, each with a count and a cover photo. Tapping
an entry shows its photos. Counts come from `photos.places` (see [Integration](#integration)).

A map with background tiles is vx scope. The `photos` schema already defines `photos.markers`
so a later map widget needs no provider change. When it is designed, the tile source needs its own
decision: a new network host and possibly a dependency, and OpenStreetMap's public tiles allow
this use only with a distinct User-Agent, visible attribution, a cache of at least 7 days and no
prefetching or offline caching ([tile usage policy](https://operations.osmfoundation.org/policies/tiles/)).

### Holding and resuming

- The ambient element never holds the view and is not kept: it is a glance element.
- The Photos widget holds the view while open and touched within the hold period, and while a
  video or its own slideshow plays (design 4.7); pausing the slideshow releases the hold.
- When minimised or replaced, the widget is kept for 30 minutes (configurable) with its tab,
  list or search, scroll position and open photo, and resumes there (design 4.2).

## Commands

Core commands, provider-neutral, in the v1 exposure table (design 4.1). Voice exposure is not decided.

| Command                          | Arguments                                                                                                                               | Exposure     | Behaviour                                                                                                                                                                                                               |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `photos.next`, `photos.previous` | `element?` (defaults to the first Photos element in the current layout)                                                                 | `ui`, `mqtt` | Step the slideshow; restarts the interval                                                                                                                                                                               |
| `photos.pause`, `photos.resume`  | `element?`                                                                                                                              | `ui`, `mqtt` | A pause lasts until resumed or the next return to the ambient view                                                                                                                                                      |
| `photos.show`                    | One of `person`, `album`, `tag`, `place` (a name) or `source` (`{ kind, id }`); `target`: `slideshow` (default) or `widget`; `minutes?` | `ui`, `mqtt` | `slideshow`: temporarily replaces the element's sources (default 60 minutes, at most 24 hours), never changing saved settings. `widget`: opens the Photos widget on that source (same placement rules as `widget.open`) |
| `photos.restore`                 | `element?`                                                                                                                              | `ui`, `mqtt` | Ends a `photos.show` override                                                                                                                                                                                           |

- Names are matched case- and accent-insensitively against the provider's `sources`; an
  ambiguous or unknown name fails with the candidates listed, and does nothing.
- Over MQTT these never reveal photo contents. The core may publish the slideshow's state
  (playing, paused, override active) but not people's names, places or images.
- None needs local confirmation: they change only what is on screen.

## Configuration

### Plugin instance

Per plugin instance (stored in `instanceSettings`). The API key is a credential: stored under
ADR-014, sent only in `hello`, and never logged.

Required:

- **Server URL**, for example `https://photos.example.lan`. The plugin appends `/api`.
- **API key** (credential), created in Immich under Account Settings → API Keys.

Optional:

- **Include partners' photos** (default off).
- **Include albums shared with this user** (default on).
- **Image cache size** (default 500 MB).
- **Refresh interval** for sources and slideshow decks (default 60 minutes).

### Ambient Photos element

Stored with the layout element by the core:

- **Sources:** one or more albums, folders (with or without subfolders), people, tags,
  favourites or on-this-day. Default: favourites. Also chosen from the Photos widget with **Show
  on the photo frame**.
- **Order:** shuffle (default), newest first, date taken.
- **Interval:** default 30 seconds; 10 seconds to 10 minutes.
- **Pair photos:** default on.
- **Caption:** default on.
- **Live photo motion:** default on. **Include videos:** default off.
- **Pause at night or while dimmed:** default on.

### Recommended Immich setup

Documented in the setup wizard; these are changes the administrator makes in Immich, not Skyhold.

- **A dedicated Immich user for the hub**, with family members sharing the albums the hub may
  show. Anything the API key can read can appear on a kitchen screen; this keeps private photos
  off it, and is the agreed approach for photos of children.
- **A scoped API key** with only these permissions:

  | Permission    | Used for                                |
  | ------------- | --------------------------------------- |
  | `asset.read`  | Asset details, search, timeline, cities |
  | `asset.view`  | Thumbnails, previews and video playback |
  | `album.read`  | Albums and their contents               |
  | `person.read` | People and face thumbnails              |
  | `face.read`   | Face positions for cropping             |
  | `tag.read`    | Tags                                    |
  | `folder.read` | Folders view                            |
  | `map.read`    | Coordinates for place counts            |
  | `memory.read` | "On this day" (optional)                |

  The plugin never needs `asset.download` or any `create`, `update` or `delete` permission. At
  startup it checks which features work and sets `features` accordingly rather than failing.
  Immich answers a full-size request for a web-ready photo (a JPEG, for example) with its
  original, which needs `asset.download`. Without it Immich refuses, so the plugin shows the
  preview instead, and asks for the preview straight away from then on; a refusal does not
  mark Immich unavailable.

- **Video transcoding** so the hub can play videos: Chromium on Linux decodes H.264, VP9 and AV1
  in software, but phone videos are often HEVC, which it is not expected to play on the
  Raspberry Pi 5. Set Immich's transcoding so HEVC is not an accepted codec (target H.264,
  1080p or lower). Videos that still cannot be decoded show their poster and "Can't play this
  video here".

## Integration

### API

Immich REST API, authenticated with the `x-api-key` header. Official references:
[API documentation](https://api.immich.app/), the
[OpenAPI document](https://github.com/immich-app/immich/blob/main/open-api/immich-openapi-specs.json)
and [obtaining an API key](https://docs.immich.app/features/command-line-interface/#obtain-the-api-key).

**Supported versions.** Immich v3.4 and v4.0 (current release v4.0.1). The plugin reads
`GET /api/server/version` at startup and reports `down` with a reason below v3.4. The endpoints
below were checked against the v3.4.2 and v4.0.1 OpenAPI documents (v4 publishes OpenAPI 3.1).
None of the v4 breaking changes affects the plugin: search responses lost `total`, `albums` and
`facets` (unused), the `original` thumbnail size and the asset's `resized` went (never used), and
empty text fields such as an unnamed person's name are now `null` rather than `""` (both are
treated as absent).

| Purpose                    | Endpoint                                                                  | Permission                 |
| -------------------------- | ------------------------------------------------------------------------- | -------------------------- |
| Reachability               | `GET /api/server/ping`, `GET /api/server/version`                         | none                       |
| Features                   | `GET /api/server/features` (`smartSearch`, `facialRecognition`, `map`, …) | none                       |
| Albums                     | `GET /api/albums`, `GET /api/albums/{id}`, `GET /api/albums?assetId={id}` | `album.read`               |
| People and faces           | `GET /api/people`, `GET /api/people/{id}/thumbnail`, `GET /api/faces?id=` | `person.read`, `face.read` |
| Tags                       | `GET /api/tags`                                                           | `tag.read`                 |
| Folders                    | `GET /api/view/folder/unique-paths`, `GET /api/view/folder?path=`         | `folder.read`              |
| Timeline                   | `GET /api/timeline/buckets`                                               | `asset.read`               |
| Lists, search and decks    | `POST /api/search/metadata` (`filter`, cursor paging, up to 1000 a page)  | `asset.read`               |
| Large-source sampling      | `POST /api/search/random`                                                 | `asset.read`               |
| Description search         | `POST /api/search/smart` (only when `smartSearch` is enabled)             | `asset.read`               |
| Asset detail               | `GET /api/assets/{id}` (EXIF, people, tags)                               | `asset.read`               |
| Images                     | `GET /api/assets/{id}/thumbnail?size=thumbnail\|preview\|fullsize`        | `asset.view`               |
| Video and live-photo clips | `GET /api/assets/{id}/video/playback` (byte ranges)                       | `asset.view`               |
| Places                     | `GET /api/map/markers` (coordinates with city, state, country)            | `map.read`                 |
| On this day                | `GET /api/memories`                                                       | `memory.read`              |

### Mapping to the `photos` schema

- **Sources:** albums, people (named, not hidden), tags (with `parentId` from Immich's tag
  hierarchy), folders (paths as ids, parent from the path), favourites and memories.
- **Image refs:** `small`, `screen` and `full` map to Immich's `thumbnail`, `preview` and
  `fullsize` sizes. The plugin never fetches originals, which can be RAW or HEIC files the
  renderer cannot decode. Refs are `<assetId>:<size>`; the plugin keeps no URL in them.
- **Video:** `video` refs map to `video/playback`; a live photo's `motion` ref maps to
  `video/playback` of its `livePhotoVideoId`. The plugin streams Immich's answer through the media
  path with the requested byte range, so a long video is never held in memory. HLS streaming
  endpoints are not used.
- **Dimensions:** `width` and `height` must be as displayed. Confirm whether Immich's asset
  `width` and `height` already account for EXIF orientation; if not, swap them for orientations
  5 to 8.
- **Focus:** face bounding boxes from `GET /api/faces`, normalised by the face's
  `imageWidth` and `imageHeight`. Fetched only for the slideshow's next items, not for whole
  pages.
- **Time:** `takenAt` from EXIF `dateTimeOriginal` with `timeZone` when Immich has one, otherwise
  the asset's `localDateTime` without an offset.
- **Places:** `photos.places` groups `map/markers` by country, state and city and counts them,
  cached until the next refresh. Covers come from the first asset in each group.

### Slideshow decks

The core asks for a deck with `photos.deck`; the plugin lists matching ids (paged
`search/metadata` with `visibility: timeline`, or the folders view for a folder), merges and
deduplicates them, and returns at most 20 000 items with their dimensions, kind and time. A larger
source returns a `search/random` sample marked `truncated`, drawn in batches of at most 1000
(Immich refuses a larger `size`), deduplicated, until the deck is full or a batch adds nothing
new. The core shuffles, pairs and keeps
the position, and asks again on the refresh interval and on reconnect, keeping its position.

The plugin prefetches the `screen` image for the next few deck items the core announces, into its
image cache, so the slideshow survives an Immich outage. It keeps each image's `photos.get`
details beside its images too, and answers from them only when Immich cannot be reached and the `screen` image is cached; a photo Immich says is
gone is never served from the cache. While the deck cannot be read, the core's slideshow goes
round the photos it has lately shown (up to 100), tries the deck once at each step, and carries
on from where it stopped once Immich answers again.

### Folders

Immich's folders view groups assets by their original file path on the server. It suits
**external libraries** or a storage template that files photos by folder. For phone uploads with
the default storage template the folders are internal upload paths, and albums are the better
choice; the settings screen says so. The `originalPath` search filter is deprecated since v3.2,
so folders use the folders view. `GET /api/view/folder` lists one folder, so "with subfolders"
also reads every path below it from `unique-paths`.

### Data flow

Immich → plugin (fetch, cache) → SDK boundary → core (validation, slideshow, commands) → Photos
element and widget. Sources and features flow as `state.update`; browsing, search, detail and
decks as `capability.query` (ADR-020); images and video through the media path (ADR-019).

## Privacy

A kitchen display is seen by everyone in the house and by visitors.

- What the hub can show is limited by the Immich account and API key (see
  [Recommended Immich setup](#recommended-immich-setup)).
- People's names are not shown in the ambient caption by default; the full widget shows them.
- Immich's locked, hidden and archived assets are never requested.
- The image cache lives in the instance data directory, is size-capped, and is cleared when the
  instance is removed. Backups do not include it.
- Logs record asset ids and timings, never image contents, file names, names or places.

## Connection probe

**Test connection** sends one `GET <url>/api/users/me` with the API key in `x-api-key`, which
returns the key owner's profile when the key is accepted. HTTP 401 or 403 means the key was
refused or lacks permission; HTTP 404 usually means the URL does not point at Immich. It reads no
assets or albums.

## Failure behaviour

Health states are the core's `ok | degraded | down` ([design 5.4](../skyhold.md#54-protocol-and-supervision)).

| State      | Examples                                                                                 | Behaviour                                                                                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | Immich unreachable or restarting; a source deleted; a permission missing; slow responses | The slideshow continues with cached photos; the widget shows cached data with its age and an "Immich unavailable" note; queries for uncached data fail softly; retries with backoff |
| `down`     | API key rejected (401); unsupported server version; repeated connection failure          | Reports `down` with a reason. The ambient element shows a calm placeholder. An auth failure does not retry until the key changes. Nothing else is affected                          |

- An image or video that fails to load is skipped in the slideshow and shown as a placeholder in
  the widget.
- An empty source shows a message in the element's settings, and the slideshow falls back to
  favourites.
- A `photos.show` with an unknown name fails with a result listing candidates; the slideshow is
  unchanged.

## Implementation notes

Checked against a fake server, against a real Immich 3.4.1 server on the panel (qualification
checks 9.10 to 9.14), and on a development machine against real Immich 3.4.2 and 4.0 servers
after the move to `filter` and cursor search:

- **`GET /api/memories`** takes `for` as a plain date (`YYYY-MM-DD`); Immich 3.4 answers 400 to a
  full timestamp, which made the plugin report itself unavailable at start-up. It sends the date
  in the hub's time zone, and the fake server validates the parameter as 3.4 does. A failed
  connection logs the error kind and status (never the key or a response body).

- **The core slideshow** ([`packages/core/src/services/photos.ts`](../../packages/core/src/services/photos.ts))
  keeps each Photos element's deck, position, pairing, pause and override at
  `widgets.slideshows.<elementId>` (design 4.1 fixes the state roots, so not under a `photos`
  root). It reads one slide at a time with `photos.get`, which gives image refs and face boxes,
  and asks for the next photo's detail ahead of time, which also warms the plugin's image cache.
  Element settings are stored per element id and changed with the UI-only `photos.configure`
  from **Photos settings** on the element in edit mode (sources, order, interval, pairing,
  caption, motion, videos, pause while dimmed); the default is favourites.
- **Pause** lasts until resumed or until the element's layout is shown again (the return to the
  ambient view). "Pause at night" follows the display's dimmed or asleep state; there is no
  separate night schedule.
- **Dimensions:** the plugin uses the asset's `width` and `height` when present and falls back to
  the EXIF size, swapped for orientations 5 to 8. It takes Immich's own `width` and `height` as
  already oriented.
- **Search:** metadata search by source, dates, place and favourites; description search only
  when the server reports `smartSearch`. Requests use Immich's `filter` object, `orderBy` and the
  opaque `cursor` (v3.2 and later), not the top-level fields and `page` numbers deprecated in
  v3.2. People and tags use `all`, as those fields did, and a tag also matches its sub-tags. Immich
  3.x returns no cursor for description search in this form, so there it shows one page; 4.0
  pages it. Several sources in one list use the first; decks merge
  every source. People and tag filters from the detail view open that source's list.
- **Photo detail:** pinch, double-tap and **Zoom in** and **Zoom out** (up to 5
  times; the full-size image loads once zoomed, and the screen one stays until it has); a finger pans
  while zoomed, and a sideways swipe steps while not; a live photo moves while held, or while
  **Live** is on. The timeline's scrubber is a slider with **Go to**, by month.
- **Videos** play as the hub's video session (`video.play` with `photo`), so the
  doorbell, the one-audible-source rule and Now playing apply. The session's title is only "Video",
  because it may leave the hub and photo details must not. No place is kept and no progress sent.
- In `pnpm dev:ui` there is no media path, so the Photos element keeps its placeholder there.
- `test/fixtures/openapi-subset.json` records the paths, query parameters and schema fields the
  plugin uses, with each schema's deprecated fields, from the v4.0.1 OpenAPI document. The tests
  fail if a request sends a field missing from it or deprecated in it. To recheck against a new
  release, download that tag's `open-api/immich-openapi-specs.json` and run
  `pnpm --filter @skyhold/plugin-immich openapi:subset <file> <tag>`.

## Future work

- A map of where photos were taken, with background tiles (vx).
- Adaptive video streaming through Immich's HLS endpoints, once the media path supports it.
- Favourite or rate a photo from the hub, as plugin commands under explicit host grants
  (ADR-011), with the matching key permissions.
- Cast a photo or the slideshow to a DLNA target.
- Several Immich instances merged in one slideshow.

## Definition of done

- [x] Plugin document approved; ADR-019 and ADR-020 accepted; `photos.*` command exposure in
      the design's table.
- [x] ADR-019 and ADR-020 implemented.
- [x] Connects with a scoped API key, checks the server version and features, and reports the
      `features` the key allows.
- [x] The ambient element shows a shuffled, non-repeating slideshow from the configured sources,
      with face-aware cropping, portrait (or landscape) pairing and cross-fades without partial
      images.
- [x] Live photo motion plays once, muted; videos are skipped unless enabled.
- [x] `photos.next`, `previous`, `pause`, `resume`, `show` and `restore` work from the UI and
      MQTT, and `photos.show` by a person's name changes the slideshow without changing settings.
- [x] The slideshow keeps running from the cache while Immich is unreachable (`degraded`); a
      rejected key reports `down` without retrying.
- [x] The Photos widget browses the timeline, albums, people, tags, folders and places, searches,
      and resumes where it was left within the resume window.
- [x] The detail view shows date and time with time zone, place, people, tags, albums,
      description and camera details, and plays videos through the media session.
- [ ] Video playback verified on the Raspberry Pi 5 with Immich-transcoded H.264 at 1080p
      (non-blocking, [design section 13](../skyhold.md#13-hardware-qualification)).
- [x] The API key never reaches the renderer or the logs; no Immich URL reaches the renderer.
- [ ] Tests run against a fake Immich server built from recorded responses of the pinned version,
      with no real keys or personal photos in fixtures.
- [x] Checked against a real Immich instance, read-only (3.4.1 on the panel; 3.4.2 and 4.0 on a
      development machine).
