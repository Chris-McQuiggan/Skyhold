# Jellyfin Plugin

The canonical requirements are in [the design](../skyhold.md#46-media-session-and-casting);
this document adds provider-specific detail. Keep shared capability contracts provider-neutral;
put only this provider's behaviour here.

## Purpose

[Jellyfin](https://jellyfin.org/) is the household's self-hosted media server: films, TV series,
Live TV with a programme guide and recordings, music, audiobooks and books. This plugin brings it
to the kitchen screen, so that:

- anyone can see what is on TV now and later in a touch-friendly guide, and watch a channel;
- recorded programmes, films and series can be browsed and watched on the hub, picking up where
  they were left, with the doorbell pausing them like any other hub media;
- children get their own simple way in, limited to what their restricted Jellyfin user may see;
- Jellyfin music and audiobooks can be the source behind the Music widget, when settings choose
  Jellyfin rather than Music Assistant;
- books, and everything else Jellyfin does, stay available in Jellyfin's own web UI as a web
  widget.

As with [Mealie](mealie.md), the plugin is split by what each part does best: native T1 widgets
bound to provider-neutral capabilities for the things a kitchen screen needs to do well (the
guide, watching, music), and a T3 web widget for the rest. Another media server could replace this
plugin without changing the native widgets. Jellyfin's API, users, policies and device profiles
stay in this document.

## Status

**Experimental, vx.** The plugin is built but not yet reliable, so its manifest marks it
`skyhold.experimental`: the hub starts it, and the admin remote shows it, only while
`"experimental": true` is set in `config.jsonc` ([admin
remote](../architecture/admin-remote.md#what-can-be-changed)). Checked against a fake server built
from the 12.4 OpenAPI document. Its decisions below stand.

| #   | Decision                                                                                                                                                                                                                                                                      | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | The design lists Jellyfin as a T3 web UI (4.2). Jellyfin's web client works, but its guide and player are built for a mouse or a TV remote, not a shared touch panel, and a child signed in to it can sign out and choose another user. Native, web, or both, and split how?  | **Both, split by feature.** A native T1 **Watch** widget for video (TV guide, Live TV, recordings, films, series), the existing T1 **Music** widget for music and audiobooks (D5, D6), and a `jellyfin` web widget declaration for books (D7) and everything else (settings, collections, metadata editing, SyncPlay). One video widget with tabs, not one widget per feature: guide, recordings and the library are the same task ("find something to watch") and share the player                                                                                                                                                                                                        |
| D2  | How the hub plays Jellyfin video natively. The media path ([ADR-019](../adr/ADR-019-plugin-media-path.md)) serves byte-range video up to `video/mp4` and `video/webm` and excludes HLS. Jellyfin's own clients use HLS, whose controllers Jellyfin 12 hides from its API spec | **Progressive streams, no HLS.** Files the hub can decode play directly with byte ranges. Everything else, and every Live TV channel, plays as a progressive MP4 that Jellyfin transcodes on the fly; seeking a transcode asks for a new stream from the new position. Uses [ADR-019](../adr/ADR-019-plugin-media-path.md): a transcode is an `unbounded` response (no size, no ranges, exempt from the 32 MiB cap, never cached), which needs the `media:unbounded` grant on each Jellyfin instance; ADR-019 also allows the audio types (D6) and subtitles (`text/vtt`). HLS with `hls.js` (a runtime dependency) stays [future work](#future-work)                                      |
| D3  | Which capabilities the native widgets bind to. `media.library` is shaped for music (artists, albums, tracks, players)                                                                                                                                                         | **Two new provider-neutral capabilities:** `video.library` (films, series, seasons, episodes, recordings, continue watching, next up, and playable sources) and `tv.live` (channels, programmes, scheduled recordings). Music and audiobooks use the existing `media.library`. Needs catalog entries and SDK schemas                                                                                                                                                                                                                                                                                                                                                                       |
| D4  | Children's access: a variation on Kids TV that relies on a restricted Jellyfin user                                                                                                                                                                                           | **A second plugin instance signed in as the child's restricted Jellyfin user, opened through a configured Watch widget with the kids presentation** (default name "Kids films"; "Kids TV" stays YouTube Kids). Jellyfin's parental controls are the boundary for the library: the hub adds no content filtering of its own, as for YouTube Kids. Jellyfin cannot limit Live TV channels per user, so the kids instance shows Live TV only for channels listed in its settings, default none. No `jellyfin` web widget is offered for a kids instance, because the web UI lets a child sign out and pick another user ([Kids](#watch-kids-presentation))                                    |
| D5  | Choosing which plugin a widget uses when two provide the same capability: two Jellyfin instances (adult and kids) both provide `video.library`, and Jellyfin and Music Assistant both provide `media.library`. The core today shows the most recently updated provider        | **A source per capability for each configured widget, with the core's choice as the default.** A configured widget (an app in the dock and Apps) may map each capability its widget uses to provider instances, and never falls back outside them: "Watch" uses the adult instance, "Kids films" the kids instance. **Settings › Music › Music from** chooses Music Assistant or Jellyfin for the Music widget and Now playing, rather than mixing both libraries in one widget. Mixing is [future work](#future-work). [ADR-029](../adr/ADR-029-configured-widgets-and-source-mapping.md) (accepted; changes `plugins.capabilities` selection, design 5.3)                                |
| D6  | Where Jellyfin music plays. Music Assistant plays on speakers, including the hub through DLNA; Jellyfin has no player for the hub                                                                                                                                             | **On the hub only, through a core hub audio player.** The core keeps the hub's queue (authoritative Skyhold state) and the renderer plays it in one persistent audio element outside any widget, fed through the media path, so music keeps playing when the Music widget closes. It is a hub source for the audio rule, the doorbell and Now playing ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md)). Jellyfin's own remote control of other clients is not used. [ADR-030](../adr/ADR-030-hub-audio-player.md) (accepted). A household with Music Assistant can instead add Jellyfin as a Music Assistant music source and keep **Music from** on Music Assistant |
| D7  | Reading books. Jellyfin 12 moved book support into the server, with a redesigned reader in its web client for EPUB, PDF and comics. A native reader needs EPUB and PDF rendering, which means a runtime dependency                                                            | **In the `jellyfin` web widget in v1,** using Jellyfin's own reader, which also keeps reading progress in Jellyfin. The declaration opts in to holding the view while open (design 4.2), because reading involves long gaps without touch; presence still limits the hold (design 4.7). A native reader, comics first because they are images, is [future work](#future-work)                                                                                                                                                                                                                                                                                                              |
| D8  | Scheduling recordings from the guide                                                                                                                                                                                                                                          | **Single programmes, and the whole series when Jellyfin offers one,** as plugin commands `plugin.jellyfin.record` and `plugin.jellyfin.cancel-recording` (ADR-011), UI-only, offered only when the instance's Jellyfin user has **Allow Live TV recording management**, and never in the kids presentation. **Record series** appears only for a programme Jellyfin marks as part of a series, and uses the server's series defaults (new episodes, any time, the same channel); changing those settings stays in the web widget. series recordings included in v1                                                                                                                         |
| D9  | Signing the hub in to Jellyfin. Admin API keys act with full server rights and are not tied to a user, so parental controls would not apply                                                                                                                                   | **A user access token, never an API key.** Setup signs in with Quick Connect (a code approved from a phone already signed in to Jellyfin) or, failing that, a username and password used once and not stored. Only the resulting access token is kept, as a credential (ADR-014). Each instance appears in Jellyfin's **Devices** list as "Skyhold", where it can be revoked                                                                                                                                                                                                                                                                                                               |
| D10 | What the hub writes back to Jellyfin                                                                                                                                                                                                                                          | **Playback progress and watched state only,** reported as any Jellyfin client does, so a film stopped on the hub resumes on the television and episodes are marked watched. Plus D8's recordings. Nothing else: no favourites, ratings, metadata or deletion from the native widgets                                                                                                                                                                                                                                                                                                                                                                                                       |

## Manifest summary

| Field             | Value                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kinds             | `datasource`, `webwidget`                                                                                                                                                                              |
| Provides          | `video.library` and `tv.live` (D3; state, queries, images and streams), `media.library` (music and audiobooks; state, queries, artwork and audio)                                                      |
| Consumes          | None                                                                                                                                                                                                   |
| Commands          | `plugin.jellyfin.record`, `plugin.jellyfin.cancel-recording` (D8), UI-only                                                                                                                             |
| Command requests  | `media:unbounded`, a host permission for transcodes and live TV (D2), not a command. Playback is core `media.*` commands on the hub's own session; music queue commands go to the core hub player (D6) |
| Network           | The configured Jellyfin server only: the REST API, its WebSocket and streams for the datasource, and the server's origin for the web widget                                                            |
| Storage           | Yes: a size-capped image cache, and the last-fetched guide (24 hours ahead), so the guide survives a short outage                                                                                      |
| Runtime libraries | None. The SDK's REST client and the WebSocket client built into Electron's Node.js. Jellyfin's official TypeScript SDK (`@jellyfin/sdk`) would add axios and is not needed for about thirty calls      |

### Web widget declaration

| Field                 | Value                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default name and icon | Jellyfin                                                                                                                                                      |
| Start URL             | The instance's server URL followed by `/web/`                                                                                                                 |
| Scope                 | `domain`: the configured Jellyfin host only ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)). Links out to TMDB, IMDb and other providers are blocked |
| Sign-in               | A person signs in inside the view; the session lives in the instance's `persist:<instanceId>` partition (ADR-014). The plugin's token is not used there       |
| Media bridge          | `media: true` ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md)), so video and music played in the web UI join the media session          |
| Resume window         | 24 hours with the page and media position (design 4.2, "Video and music")                                                                                     |
| Hold                  | While playing, and opted in to holding while open (D7)                                                                                                        |
| Pop-ups, downloads    | Denied (ADR-010 default)                                                                                                                                      |
| Device permissions    | None requested                                                                                                                                                |
| Offered for           | Adult instances only (D4)                                                                                                                                     |

## Responsibilities

| Concern                                                                 | Owner                                                                   |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Talking to Jellyfin, mapping its data to the schemas                    | This plugin                                                             |
| Choosing direct play or transcode, opening and closing live streams     | This plugin, from the hub's [device profile](#playback)                 |
| Reporting playback progress and watched state to Jellyfin (D10)         | This plugin, from position updates the core passes on                   |
| Image and guide caches                                                  | This plugin                                                             |
| Libraries, guide data, recordings, resume points, parental controls     | Jellyfin (the hub never holds a copy as its own)                        |
| What the Watch widget shows, the playing item and position for resuming | Core, in the widget's snapshot (`widgets` state)                        |
| The hub's music queue and the persistent audio element (D6)             | Core hub player and the renderer                                        |
| Which provider a configured widget or the Music widget uses (D5)        | Core settings                                                           |
| The audible-source rule, interrupts, Now playing                        | Core media session (design 4.6, ADR-022)                                |
| Watch widget rendering, including the kids presentation                 | T1 Watch widget in `apps/ui`                                            |
| The `jellyfin` web view, its scope, its session and media bridge        | Shell (generic T3 behaviour; this plugin only declares it)              |
| What a child may see                                                    | Jellyfin user policy for library content; instance settings for Live TV |

## Capabilities

The shared contracts are provider-neutral and are defined in `packages/sdk` when implementation
starts, as `photos` and `recipes` are. This section says what Jellyfin fills in.

### `video.library` (D3)

Published state: the provider's libraries (films, series, recordings) with counts, and features
(whether recordings exist, whether search is available).

Queries (ADR-020):

| Query            | Purpose                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `video.home`     | Continue watching, next up (the next episode of series in progress), recently added, recently recorded                              |
| `video.list`     | One library or a recordings group (films, series, programmes), paged and sorted (name, added, released), with a genre filter        |
| `video.item`     | One item in full: a series' seasons, a season's episodes, a film's or episode's overview, runtime, rating, resume position, watched |
| `video.search`   | Text search across the libraries                                                                                                    |
| `video.playback` | A stream for an item: a media ref, whether it seeks by range or by restart, audio tracks and subtitle tracks (refs)                 |
| `video.progress` | Notification from the core of position, pause and stop for the playing item, which the plugin reports to Jellyfin (D10)             |

An item carries an id, kind (`film`, `series`, `season`, `episode`, `recording`), name, series and
episode numbering where relevant, year, runtime, parental rating as Jellyfin reports it, overview,
image refs by size (poster, wide), resume position, played flag and playable flag. Images and
streams reach the renderer only through the media path (ADR-019).

### `tv.live` (D3)

Published state: whether Live TV is available to the instance's user, the channels the instance
shows (number, name, logo ref, favourite), and the programme now and next on each.

Queries:

| Query           | Purpose                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------- |
| `tv.guide`      | Programmes for a set of channels over a time window, for the grid (paged by channel)          |
| `tv.programme`  | One programme in full: overview, episode title, start and end, rating, recording state        |
| `tv.recordings` | Scheduled and in-progress recordings, and series recordings                                   |
| `tv.playback`   | A live stream for a channel, as `video.playback`; it opens a tuner, so it is never prefetched |

A programme carries an id, channel id, title, episode title, start and end as instants, an
optional image ref, flags (film, series, news, kids, live, repeat), whether a recording is
scheduled, and whether its series is set to record. A series recording carries an id, the series
title, channel and image ref. Times are `Temporal.Instant` and are shown in the hub's time zone
(ADR-007).

### `media.library`

As defined for [Music Assistant](music-assistant.md#capabilities): Jellyfin fills the `artist`,
`album`, `track`, `playlist` and `audiobook` kinds, with artwork refs. It provides no
`media.players`; Jellyfin music plays on the core hub player (D6). Audiobooks carry their chapters
and Jellyfin's resume position.

## User experience

### Watch widget

```text
+--------------------------------------------------------------+
| Watch   Guide  Recordings  Films  Series                [⌕]  |
+--------------------------------------------------------------+
|        18:00          18:30          19:00          19:30    |
| 1 BBC  | News at Six   | Regional  | The One Show         |  |
| 2 BBC  | Antiques Road Trip          | Eggheads  | Gardeners |  |
| 4 ITV  | Tipping Point              | Regional  | Emmerdale |  |
| ...                                                           |
+--------------------------------------------------------------+
| Continue watching  [poster][poster][poster]                  |
+--------------------------------------------------------------+
```

- **Guide** (the default tab when Live TV is available): channels down the side and time across,
  starting at the current half hour with a "now" line. Rows are tall enough for the reach-zone
  touch sizes (ADR-015); the grid scrolls by drag and by visible earlier and later buttons, and
  **Now** returns to the present. Favourite channels first when the user has favourites. Tapping a
  programme on now offers **Watch**; any programme offers its details and, under D8, **Record**
  or **Cancel recording**, and for a programme in a series **Record series** or **Cancel series
  recording**. A programme set to record is marked, with a different mark when its series is.
- **Recordings:** recorded programmes grouped as Jellyfin groups them (series, films, other),
  newest first, with what is recording now, what is scheduled, and the series set to record,
  each of which can be cancelled.
- **Films** and **Series:** the user's film and series libraries, as posters, with a genre filter.
  A series opens to its seasons and episodes, with watched marks and next up.
- **Search:** one box with the on-screen keyboard across films, series and recordings.
- **Continue watching** and next up sit at the bottom of every tab, within reach.
- Times and durations use Temporal and `Intl` (ADR-007); layout uses logical CSS properties.

### Watch widget: playing

- Video plays inside the widget; **Expand** grows the widget (design 4.2). Controls stay in a bar
  at the bottom of the widget: play or pause, back 10 seconds, forward 30 seconds, a seek bar,
  audio track, subtitles, mute and volume. They hide after a few seconds of playing and return on
  touch. While the sound is off, the button that turns it on stays.
- **Resume:** an item with a resume point offers **Resume from 42 min** and **Start from the
  beginning**.
- **Episodes:** at the end of an episode, the next one is offered with a countdown and
  **Cancel**; it never starts by itself without the countdown being shown. It starts where it was left, as
  it does when someone skips to it. Episodes that cannot be played are passed over, the next season
  follows the last episode of this one, and specials have no place in the order.
- **Live TV** has no seek bar. Pausing a live channel stops the stream and frees the tuner;
  **Play** rejoins live. Channel up and down buttons and **Guide** switch channel without leaving
  the player.
- A playing video is a hub source: Now playing shows it, the doorbell pauses it and resumes it on
  dismiss, MQTT `media.pause` reaches it, and starting it with sound pauses whatever else had sound
  ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md)).

### Watch: kids presentation

The kids presentation is the same widget, opened from a configured widget mapped to a kids instance (D4,
D5). It is a variation on Kids TV for children who cannot read yet, or cannot read well:

```text
+--------------------------------------------------------------+
|  [  big poster  ] [  big poster  ] [  big poster  ]          |
|  Bluey            Hey Duggee       Paddington                |
|                                                              |
|  [  big poster  ] [  big poster  ] [  big poster  ]          |
+--------------------------------------------------------------+
|  [▶ Keep watching]        [On TV now]                        |
+--------------------------------------------------------------+
```

- **Posters only,** large, with the title under each. A series opens straight to its episodes in
  order with the next unwatched one first. No guide grid, no recordings tab, no record buttons,
  no search unless the instance turns it on, no audio or subtitle menus (the defaults from the
  Jellyfin user's settings apply).
- **On TV now** appears only when the instance lists channels (D4), and shows those channels'
  programmes now as large tiles.
- What appears is exactly what the restricted Jellyfin user may see. The hub does not filter
  library content, and a misconfigured user shows the child too much: setup checks the user policy
  and warns ([Recommended setup](#recommended-jellyfin-setup)).
- Outside the user's access schedule, Jellyfin refuses requests. The widget then shows a friendly
  "Not now" picture with the next allowed time, rather than an error.
- It is meant to be opened into the shared band, within a child's reach, growing into an empty
  adult zone as Kids TV does (design 4.2). Playback controls are the same bar, with larger targets.

### Music from Jellyfin

When **Music from** is Jellyfin (D5), the Music widget browses Jellyfin's artists, albums,
playlists and audiobooks exactly as it browses Music Assistant, with these differences:

- **Playing on** offers only this hub (D6). Play, play next and add to queue act on the core's hub
  queue; the queue view, shuffle and repeat work as for any player.
- Music keeps playing when the widget closes; Now playing and the dock control it.
- Audiobooks resume from Jellyfin's position and offer their chapters.

When **Music from** is Music Assistant, Jellyfin provides no music to the hub directly, and its
music is reachable only if Music Assistant has Jellyfin as a source.

### Books and the rest of Jellyfin

The `jellyfin` web widget (D1, D7) opens Jellyfin's web client, signed in as a person, for books
with Jellyfin's reader and for anything the native widgets do not do. From the Watch widget, an
item's details offer **Open in Jellyfin**, which opens the web widget on that item.

### Holding and resuming

- The Watch widget holds the view while a video plays (design 4.7), not while browsing beyond the
  normal hold period after a touch.
- Minimised or replaced, it is kept for 24 hours (design 4.2, "Video and music") with its tab,
  scroll, open item, and playing item and position. A live channel resumes on that channel, live.
- The snapshot holds the provider instance, view, item ids and position, never stream refs or the
  token. Resuming asks the plugin for a fresh stream at the saved position.
- The core hub player keeps its queue and position across a restart (design 16) and does not
  start playing again by itself.

## Commands

### Core commands

No new core commands. Native video is the hub's own media session, so the existing `media.*`
commands without a `player` argument act on it, with their existing exposure (`ui`, `mqtt` for
play, pause, stop, seek and volume). `media.next` and `media.previous` go to the channel or the episode
beside it. The widget's own buttons use the UI-only `video.media`, which never reaches another source. The hub player (D6) is reached through the same commands;
its ADR settles how `media.enqueue`, `media.next`, `media.previous`, `media.shuffle` and
`media.repeat` address it, without changing exposure.

### Plugin commands (D8)

| Command                            | Arguments                                                      | Exposure | Behaviour                                                                                                               |
| ---------------------------------- | -------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `plugin.jellyfin.record`           | `instanceId`, `programme`, `series` (boolean, default `false`) | `ui`     | Schedules a recording of one programme, or with `series` of every new episode of its series, with the server's defaults |
| `plugin.jellyfin.cancel-recording` | `instanceId`, `recording`                                      | `ui`     | Cancels a scheduled or in-progress recording of one programme, or a series recording                                    |

- Ids carry the instance prefix (ADR-020); a command naming ids of two instances is refused.
- Refused for an instance whose user lacks recording management, and never shown in the kids
  presentation. `series` is refused for a programme Jellyfin does not mark as part of a series.
- Cancelling a series recording stops future episodes; a recording already under way continues,
  and is cancelled separately.
- Neither needs local confirmation: they change what the household's server records, and both are
  reversible from the guide.

## Configuration

### Plugin instance

Per plugin instance (stored in `instanceSettings`). The access token is a credential: stored under
ADR-014, sent only in `hello`, and never logged. The device id is not a credential.

Required:

- **Server URL**, for example `https://jellyfin.example.lan`.
- **Sign in** (D9): Quick Connect or username and password, producing the **access token**
  (credential). The password is sent once to Jellyfin and never stored.
- **Presentation:** `standard` or `kids`, chosen when the instance is created. It sets the
  defaults of the configured widget created with it and whether the web widget is offered. A
  kids instance is marked restricted in the host configuration, so it is never the core's default
  source ([ADR-029](../adr/ADR-029-configured-widgets-and-source-mapping.md)).

Optional:

- **Live TV channels shown:** all channels the user can see (standard default) or a chosen list
  (kids default: none, which hides Live TV) (D4).
- **Search** in the kids presentation: default off.
- **Maximum streaming bitrate** (default 8 Mbit/s) and **maximum video height** (default 1080).
- **Preferred audio and subtitle language:** default from the Jellyfin user's settings.
- **Image cache size** (default 300 MB).

### Configured widgets and music (D5)

- Creating an instance adds a configured widget mapped to it: **Watch** for a standard instance and
  **Kids films** for a kids instance, renameable, each with its own icon. Either can be pinned to
  the dock under **Settings › Dock**.
- **Music from:** the Music app's `media.library` mapping on the admin remote's **Apps** page
  chooses among the instances that provide it (Music Assistant, a standard Jellyfin instance)
  ([ADR-029](../adr/ADR-029-configured-widgets-and-source-mapping.md)). The panel has no screen
  for it.

### Recommended Jellyfin setup

Documented in the setup wizard; these are changes the administrator makes in Jellyfin, not Skyhold.
The wizard reads the signed-in user's policy and warns about anything that differs.

- **A dedicated Jellyfin user for the hub,** not an administrator. Its watch history and resume
  points are the household's, shared by everyone at the screen. Give it the libraries the family
  watches together, **Allow Live TV access** and, if recording from the guide is wanted, **Allow
  Live TV recording management**. Leave **Allow Media Deletion From** empty, and turn off **Allow
  remote control of other users** and **Allow remote control of shared devices**.
- **A restricted Jellyfin user per child, or one for all the children,** for each kids instance:
  - **Enable access to all libraries** off, with only the children's libraries chosen;
  - **Maximum allowed parental rating** set, and **Block items with no or unrecognized rating
    information** on, so home videos and items without ratings are not shown by accident;
  - optionally **Allow items with tags** (for example a `kids` tag) for a curated list, and an
    **Access Schedule** for allowed times;
  - **Allow Live TV access** off unless channels are listed in the hub instance (D4), and
    **Allow Live TV recording management** off;
  - no deletion, no remote control, not an administrator.
- **Hide adult users from login screens and give them passwords.** This matters for every other
  Jellyfin client in the house, and for the web widget.
- **Transcoding:** allow video transcoding for the hub's users. The Raspberry Pi 5 has no H.264
  hardware decoder, so the hub decodes H.264 in software; the default 1080p limit keeps that
  comfortable, and the server does the transcoding work.

## Integration

### API

Jellyfin REST API. Official references: the running server's `/api-docs/swagger/` and
`/api-docs/openapi.json`, the [API overview](https://api.jellyfin.org/), the
[user management guide](https://jellyfin.org/docs/general/server/users/adding-managing-users) (user
policy options) and the [release notes](https://github.com/jellyfin/jellyfin/releases).

**Authentication.** Every request carries
`Authorization: MediaBrowser Client="Skyhold", Device="<hub name>", DeviceId="<per-instance id>", Version="<app version>", Token="<token>"`.
Jellyfin 12 disabled the legacy `X-Emby-Token` and `X-Emby-Authorization` headers and the
`api_key` query parameter by default
([#15559](https://github.com/jellyfin/jellyfin/pull/15559)); the plugin uses only the
`Authorization` header, plus `ApiKey` on the WebSocket URL, because the browser-style WebSocket in
Node.js cannot set headers. URLs with a token are never logged.

**Supported versions.** Minimum **Jellyfin 12.4**. 12.0 renumbered releases (10.11
was followed by 12.0), moved book support into the server, removed the `/emby/` and
`/mediabrowser/` route prefixes and some obsolete routes, including `GET /QuickConnect/Initiate`,
and hides the HLS controllers from the API specification. The plugin reads `GET
/System/Info/Public` before signing in and reports `down` with a reason below the minimum. The
endpoints below are from the Jellyfin API as the author knows it and must be checked against the
pinned server's OpenAPI document before implementation; tests record responses from it.

| Purpose                  | Endpoint                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Reachability and version | `GET /System/Info/Public`                                                                                                                   |
| Sign-in (D9)             | `POST /QuickConnect/Initiate`, `GET /QuickConnect/Connect`, `POST /Users/AuthenticateWithQuickConnect`; `POST /Users/AuthenticateByName`    |
| Identity and policy      | `GET /Users/Me` (policy: libraries, Live TV, parental rating, access schedule)                                                              |
| Libraries                | `GET /UserViews`                                                                                                                            |
| Items, search, lists     | `GET /Items` (`parentId`, `includeItemTypes`, `recursive`, `searchTerm`, `sortBy`, `startIndex`, `limit`, `fields`)                         |
| One item                 | `GET /Items/{id}`                                                                                                                           |
| Home                     | `GET /UserItems/Resume`, `GET /Shows/NextUp`, `GET /Items/Latest`                                                                           |
| Series                   | `GET /Shows/{id}/Seasons`, `GET /Shows/{id}/Episodes`                                                                                       |
| Images                   | `GET /Items/{id}/Images/{Primary\|Thumb\|Backdrop\|Logo}` (`maxWidth`, `quality`, `tag`)                                                    |
| Live TV                  | `GET /LiveTv/Info`, `GET /LiveTv/Channels`, `GET /LiveTv/Programs` (channels, time window), `GET /LiveTv/Programs/{id}`                     |
| Recordings (D8)          | `GET /LiveTv/Recordings`, `GET /LiveTv/Timers`, `GET /LiveTv/Timers/Defaults`, `POST /LiveTv/Timers`, `DELETE /LiveTv/Timers/{id}`          |
| Series recordings (D8)   | `GET /LiveTv/SeriesTimers`, `POST /LiveTv/SeriesTimers` (from `GET /LiveTv/Timers/Defaults?programId=`), `DELETE /LiveTv/SeriesTimers/{id}` |
| Playback decision        | `POST /Items/{id}/PlaybackInfo` (device profile, `maxStreamingBitrate`, `startTimeTicks`, `autoOpenLiveStream`)                             |
| Streams                  | `GET /Videos/{id}/stream` (`static=true`, ranges), `GET /Videos/{id}/stream.mp4` (transcode); `GET /Audio/{id}/universal`                   |
| Subtitles                | `GET /Videos/{id}/{mediaSourceId}/Subtitles/{index}/0/Stream.vtt`                                                                           |
| Live stream close        | `POST /LiveStreams/Close`                                                                                                                   |
| Progress (D10)           | `POST /Sessions/Playing`, `POST /Sessions/Playing/Progress`, `POST /Sessions/Playing/Stopped`                                               |
| Events                   | WebSocket `/socket`: library, user data, timer and recording changes                                                                        |
| Sign-out                 | `POST /Sessions/Logout` when the instance is removed, so the device leaves Jellyfin's list                                                  |

### Playback

1. The widget asks for `video.playback` or `tv.playback`. The plugin calls `PlaybackInfo` with the
   hub's **device profile**: containers MP4 and WebM; video H.264 up to the configured height,
   VP9 and AV1 where spike S5 shows the hardware copes; audio AAC, MP3, Opus and FLAC; text
   subtitles as WebVTT; image subtitles (PGS, DVD) burned in by the server.
2. If Jellyfin allows direct play, the ref maps to `/Videos/{id}/stream?static=true` and is served
   with byte ranges, so the media element seeks natively.
3. Otherwise the ref maps to `/Videos/{id}/stream.mp4` with Jellyfin's transcoding parameters and
   a start time, and the response is `unbounded` (D2). Seeking ends the stream and asks for a new
   ref at the new position; the widget shows a short spinner.
4. For a live channel, `PlaybackInfo` opens the live stream (`autoOpenLiveStream`). The stream is
   always unbounded. When playback stops, the plugin closes the live stream so the tuner is
   freed. Jellyfin's "no tuner available" answer shows as "All TV tuners are in use".
5. Position reports go to Jellyfin on start, every 10 seconds while playing, on pause and on stop
   (D10), with the play session id from `PlaybackInfo`.

Codec support on the Raspberry Pi 5 and the laptop, and transcoding latency on a real server,
are not yet known.

### Mapping

- **Ids:** Jellyfin item ids (GUIDs without dashes) are the plugin's ids for items, channels,
  programmes and recordings; timer ids for scheduled recordings.
- **Images:** refs are `<itemId>:<type>:<size>`, mapping `small`, `screen` and `full` to
  `maxWidth` 240, 720 and 1440, with the image tag for cache busting. No Jellyfin URL reaches the
  renderer.
- **Streams:** refs are opaque, short-lived and issued per play session; they never encode the
  token. A stream ref is forgotten when its session stops.
- **Times:** ticks (100 ns) are converted to seconds; programme start and end dates are instants.
- **Parental rating:** passed through as Jellyfin's display string for information only. The hub
  does not filter on it.
- **Live TV visibility:** a channel is shown when the user can see it and it is in the instance's
  channel list (when one is set).

### Updates

The plugin keeps one WebSocket to `/socket` for change notices (library changes, user data
changes such as watched state from another client, timer and recording changes) and refetches
what changed. Without it, it polls: the guide's now and next every minute on the minute, the
guide window every 30 minutes and at midnight, home lists every 5 minutes while the widget is
open. The guide is fetched 24 hours ahead and cached, so it survives a short outage.

### Data flow

Jellyfin → plugin (fetch, WebSocket, caches) → SDK boundary → core (validation, provider
selection, snapshots, media session) → Watch and Music widgets. Libraries, channels and now and
next flow as `state.update`; browsing, the guide and playback decisions as `capability.query`
(ADR-020); images and streams through the media path (ADR-019). Position flows back as
`video.progress` notifications and recordings as `command.invoke`. The `jellyfin` web widget talks
to Jellyfin directly in its own view and partition, without the plugin.

## Privacy

- Each instance sees what its Jellyfin user sees, and anything it sees can appear on a shared
  screen. The hub user's watch history is the household's, not a family member's.
- Over MQTT, only the core's existing now-playing sensor publishes, so the title of what plays on
  the hub is visible to MQTT consumers, as for any hub media.
- Image and guide caches live in the instance data directory, are size-capped, are cleared when
  the instance is removed, and are not backed up.
- Logs record endpoints without query strings, ids and timings, never titles, the token or the
  password.

## Failure behaviour

Health states are the core's `ok | degraded | down` ([design 5.4](../skyhold.md#54-protocol-and-supervision)).

| State      | Examples                                                                                                            | Behaviour                                                                                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `degraded` | Jellyfin unreachable or restarting; slow responses; Live TV tuner errors; WebSocket closed (polling continues)      | The guide shows its cache with its age, and Watch is disabled on it; browsing and search fail softly with "Jellyfin unavailable"; a video playing from a stream already open keeps playing until it ends or fails; reconnects with backoff |
| `down`     | Token rejected or revoked (device removed in Jellyfin); user disabled; unsupported server version; repeated failure | Reports `down` with a reason. The widgets show the reason and, for an auth failure, how to sign in again. An auth failure does not retry until the instance signs in again. Nothing else is affected                                       |

- Outside a kids user's access schedule the plugin reports `ok` with a "not allowed now" state,
  not `down`: it checks the user's schedule before treating a refused request as a revoked token.
  The exact response Jellyfin gives is to be checked against the pinned server.
- A stream that fails mid-play shows "Playback stopped" with **Try again**, which asks for a new
  stream at the last position. A file the hub cannot decode and the server cannot transcode
  shows its poster and "Can't play this here".
- A progress report that fails is retried once with the next report; a lost report only affects
  Jellyfin's resume point, not the hub.
- A recording command Jellyfin rejects shows its reason briefly; nothing is retried.
- The `jellyfin` web widget fails independently, as any T3 view (design 9).
- **A slow server** (checked against a real 12.4 server, where listing 123
  Live TV channels took up to 52 seconds and recently played music 30 seconds, while ordinary
  library requests took under 2.5 seconds):
  - A request made for a query stops after 8 seconds (`queryTimeoutSec`), before the core stops
    waiting (10 seconds),
    so Jellyfin is not left working on requests nobody waits for. It is reported as a timeout:
    health `degraded`, "Jellyfin is slow to answer", and the next answered query puts it back to
    `ok`. A broken connection is still "Jellyfin unavailable".
  - Connecting needs only the server version, the user and their libraries. Live TV (the channel
    list without each channel's current programme, then the guide) loads in the background
    with a 90-second limit (`backgroundTimeoutSec`), showing the cached channels and guide meanwhile; a failure there is
    logged and never fails the connection. One guide refresh runs at a time.
  - A guide query never waits for the guide to load: it starts the refresh and answers "still
    loading", or no rows while no channel is known yet.
  - Home asks for its sections together, and a section whose request fails is left empty rather
    than failing the page.
  - List requests whose total is not shown ask Jellyfin not to count every match
    (`enableTotalRecordCount=false`).

## Implementation notes

Checked against a fake server
built from the Jellyfin 12.4.0 OpenAPI document
([`test/fixtures/openapi-subset.json`](../../plugins/jellyfin/test/fixtures/openapi-subset.json),
recorded from `api.jellyfin.org`), in-process and in the shell's utility
process ([`e2e/plugins.spec.ts`](../../apps/shell/e2e/plugins.spec.ts)). **Not yet checked against
a real Jellyfin server**, a real tuner or real video: codecs, transcoding latency and spike S5 for a
transcoded 1080p stream are unverified.

- **Code:** [`plugins/jellyfin`](../../plugins/jellyfin/) (REST client, mapping, playback
  decisions, plugin), the schemas in
  [`packages/sdk/src/video.ts`](../../packages/sdk/src/video.ts), the core's native video session
  ([`packages/core/src/services/video.ts`](../../packages/core/src/services/video.ts)) and the
  Watch widget in [`apps/ui/src/widgets/watch`](../../apps/ui/src/widgets/watch/).
- **Sign-in (D9)** is in the admin remote, under **Credentials › Sign in to services**
  ([ADR-031](../adr/ADR-031-admin-remote.md),
  proposed): Quick Connect (`/QuickConnect/Enabled`, `Initiate`, `Connect`,
  `/Users/AuthenticateWithQuickConnect`) or a one-time password (`/Users/AuthenticateByName`),
  each step in a short-lived plugin process with the instance's own device id. Only the token is
  stored, as the `accessToken` credential. After signing in, the page lists what differs from
  [Recommended Jellyfin setup](#recommended-jellyfin-setup) (an administrator user, media deletion,
  remote control; for kids, all libraries, no maximum rating, unrated films and series not blocked,
  recording management). **Sign out** sends `/Sessions/Logout` and forgets the token. A token can
  still be set by hand in the instance's **Connection and keys** or through `credentialsFromEnv`.
- **The `jellyfin` web widget** (D1, D7) is declared for standard instances: Jellyfin's web client
  at `<url>/web/`, scope `domain` on the server's host, media bridge on, holding the view while
  open, resumed within 24 hours at the page it was on. It is a T3 view in partition
  `persist:<instanceId>` ([ADR-033](../adr/ADR-033-web-widget-views.md)), where a person
  signs in to Jellyfin themselves. Reading a book with Jellyfin's reader is not checked yet (the
  fake server serves a placeholder page).
- **Settings** as built: `url`, `presentation` (`standard` or `kids`), `channels` (Jellyfin
  channel ids), `search` (kids only), `music` (default on for standard; never for kids),
  `maxBitrateMbps` (8), `maxHeight` (1080), `audioLanguage` and `subtitleLanguage` (ISO 639 codes
  as Jellyfin reports them; default from the user's settings), `imageCacheMb` (300), `deviceId`
  and `deviceName` ("Skyhold"), and two time limits in seconds: `queryTimeoutSec` (8, from 2
  to 9) for requests made while someone browses, which must end before the core stops waiting
  for a query at 10 seconds, and `backgroundTimeoutSec` (90, from 15 to 600) for connecting,
  Live TV and the guide. Raise `backgroundTimeoutSec` for a server whose Live TV channel list is
  slow. A kids instance must also be `restricted` in the host
  configuration. Every instance needs the `media:unbounded` grant for transcodes and live TV,
  which its manifest requests.
- **Progress (D10)** reaches the plugin as the hub player's `media.progress` notification
  (ADR-030), for video as for music, instead of a `video.progress` query: the core's video session
  sends it on start, every 10 s while playing, on pause and on stop. Pausing live TV reports a stop,
  which closes the live stream and frees the tuner.
- **`plugin.jellyfin.cancel-recording`** takes `series: true` to cancel a series recording, since
  timer and series timer ids are separate in Jellyfin.
- **Streams:** direct play is `/Videos/{id}/stream?static=true` with byte ranges; anything else is
  the server's progressive `TranscodingUrl` (the device profile asks for MP4 over HTTP, never HLS)
  with `StartTimeTicks` set by the plugin and any `api_key` parameter dropped, served unbounded.
  Choosing an audio track or a burned-in (image) subtitle asks `PlaybackInfo` again with direct play
  off. Text subtitles are `Stream.vtt` timed from the stream's start. Audio uses the same decision
  with MP3 as the transcode format.
- **Audiobooks** start from Jellyfin's resume point on the first stream of a session. For that the
  hub player honours a provider's `startSec` for ranged streams too.
- **Errors:** a query failure carries the plugin's own code as `reason` (`tuners-busy`,
  `cannot-play`, `not-allowed`, `not-series`), so the widget can say "All TV tuners are in use"; a
  failed `PlaybackInfo` for a channel is taken to mean no free tuner, to be checked against a real
  server. Outside a kids user's access schedule (read from `/Users/Me` and kept in `user.json`) a
  refused request is "Not now", not `down`.
- **Updates:** the WebSocket (`/socket` with `ApiKey`) answers `ForceKeepAlive` and refetches on
  library, user data, user and timer messages; without it the plugin republishes every 5 minutes.
  The guide is fetched 24 hours ahead every 30 minutes, kept in `guide.json`, and now and next come
  from it on the minute; the channel list is kept with it so the guide shows without Jellyfin.
- **Watch widget:** guide (half-hour grid, Earlier, Later, Now, a now line, favourite channels
  first, recording marks), recordings (scheduled, in progress and series, each cancellable, and
  recorded programmes), films and series with a genre filter, search, item details with **Resume
  from** and **Start from the beginning**, seasons and episodes with watched marks and next up,
  programme details with **Watch**, **Record** and **Record series**, continue watching at the
  bottom, and the player (bar, back 10 s, forward 30 s, seek bar, audio and subtitle choices,
  volume, channel up and down, the next-episode countdown with **Cancel**, error states). The kids
  presentation and "Not now" as described above. Now playing shows native video.
- **Music from Jellyfin:** the Music widget plays a library without speakers of its own on the hub
  player only ("This hub"). Choosing Jellyfin for the Music widget is the admin remote's **Apps** page
  (map the Music app's `media.library`, ADR-029).
  With Music Assistant also present and no mapping, the core's default is the provider that
  updated most recently; set `music: false` on the instance to keep Jellyfin out of it.
- **Not built yet:** **Open in Jellyfin** on an item (opening the web widget at a given page),
  `Sessions/Logout` when an instance is deleted from the configuration without signing out first,
  the guide cache's age shown anywhere but the guide, ad blocking in the web widget (v2, ADR-010) and HLS.

## Future work

- HLS playback through the media path with `hls.js`, for adaptive bitrate and faster seeking in
  transcodes (D2); needs a runtime dependency and a change to ADR-019 for playlist rewriting.
- Mixing music from several providers in one Music widget, instead of choosing one (D5).
- A native reader, comics first, then EPUB (D7); and books in the kids presentation.
- An ambient "On TV now" element and a "Recording now" indicator.
- `widget.open` arguments to open the Watch widget on a channel or item, for Home Assistant
  automations and voice ("put CBeebies on").
- Casting Jellyfin to other Jellyfin clients from the hub.
- Changing a series recording's settings (any channel, any time, keep up to) from the hub (D8).
- Favourites and marking watched or unwatched from the hub, as plugin commands.
- One instance per person, each signed in as that person's own Jellyfin user with a configured widget
  named after them, as the [Audiobookshelf plugin](audiobookshelf.md#status) does (its D3), so
  resume points and watched state follow each person to their own devices. v1 keeps one
  household user: a film is usually watched in one sitting, while an
  audiobook runs over days and devices.

## Definition of done

- [x] Decisions D1 to D10 settled, and the capability catalog updated (D3).
- [x] ADR-029 (D5), ADR-030 (D6) and ADR-019 (D2) accepted, and the design (4.2
      tiers and configured widgets, 4.6 hub player, 5.3 source mapping) updated.
- [x] Plugin document approved.
- [x] `video.library` and `tv.live` schemas, queries and validators in `packages/sdk`.
- [ ] Signs in with Quick Connect or a one-time password, stores only the token, requires the
      approved minimum version, and reports `down` with a reason for a rejected token or an
      unsupported server. (Built and checked against the fake server, including in the shell;
      not yet checked against a real server.)
- [ ] The guide shows channels and programmes, now and next update on time, and a channel plays
      live; stopping frees the tuner.
- [ ] Recordings, films and series browse, search and play, with resume points and watched state
      shared with other Jellyfin clients.
- [ ] Direct play seeks by range; a transcode seeks by restarting at the new position; subtitles
      and audio tracks can be chosen.
- [ ] Native video is a hub source: Now playing shows it, the doorbell pauses and resumes it, and
      starting it with sound pauses other audible media.
- [ ] A kids instance shows only what its restricted user may see, shows Live TV only for listed
      channels, offers no record or web widget, and shows "Not now" outside its access schedule.
- [ ] With **Music from** set to Jellyfin, the Music widget browses and plays Jellyfin music and
      audiobooks on the hub, and music keeps playing after the widget closes.
- [ ] Recording and cancelling a single programme, and a series for a programme in one, works for
      a user with recording management and is refused otherwise.
- [ ] The `jellyfin` web widget opens within its `domain` scope, keeps a person's sign-in in its
      partition, reads a book with Jellyfin's reader, and holds the view while open.
- [ ] The Watch widget resumes its item and position within 24 hours, including after a restart;
      no snapshot holds a stream ref or the token.
- [ ] With Jellyfin stopped, the guide shows its cache and the widget recovers by itself.
- [ ] The token never reaches the renderer or the logs; no Jellyfin URL reaches the renderer.
- [ ] Tests run against a fake Jellyfin server built from recorded responses of the pinned
      version, with no real tokens or personal media in fixtures.
- [ ] Checked on the laptop for 1080p transcoded playback (spike S5), and against a real
      Jellyfin server; stated as unverified until then. The Pi 5 check is non-blocking
      ([design section 13](../skyhold.md#13-hardware-qualification)).
