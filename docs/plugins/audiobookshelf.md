# Audiobookshelf Plugin

The canonical requirements are in [the design](../skyhold.md#46-media-session-and-casting);
this document adds provider-specific detail. Keep shared capability contracts provider-neutral;
put only this provider's behaviour here.

## Purpose

[Audiobookshelf](https://www.audiobookshelf.org/) is a self-hosted server for
audiobooks and podcasts. It keeps each person's listening position, so a book started on one
device carries on wherever that person next listens. This plugin brings it to the hub,
so that:

- each family member has their own **Audiobooks** app on the hub, connected as themselves, so a
  chapter heard while cooking carries on in the car from their phone, and the other way round;
- audiobooks can be browsed by author, series and collection, and podcasts the server has
  downloaded by show, newest episodes first;
- listening on the hub has controls made for spoken word: speed, chapters, and skipping back a
  few seconds;
- everything else (adding podcasts, ebooks, managing the library) stays in Audiobookshelf's own web
  UI as a web widget.

Audiobooks and podcasts have their own native widget, **Listen**, separate from the Music widget:
listening to a book is about where you are in it, not about building a queue of tracks. The two
widgets share their building blocks (the player bar, seek bar, cover grid and the hub's audio
player). The Listen widget binds to a new provider-neutral `spoken.library` capability, not to
Audiobookshelf; another spoken-word provider could replace this plugin without changing it.
Audiobookshelf's API, users, API keys and playback sessions stay in this document.

## Status

Built (v1). Tested against a fake server shaped from the Audiobookshelf source, and checked against
a real server on the reference hub ([v1 checklist](../qualification/v1.md#audiobookshelf)). Core
contracts it relies on:
[ADR-029](../adr/ADR-029-configured-widgets-and-source-mapping.md) (configured widgets, D3) and
[ADR-030](../adr/ADR-030-hub-audio-player.md) (hub player and spoken word, D4, D7).

| #   | Decision                                                                                                                                                                                                                             | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Audiobooks and podcasts in the Music widget, or their own                                                                                                                                                                            | **A dedicated T1 Listen widget** with its own interface: progress-first home, books by author and series, podcasts by show, chapters, and spoken-word controls. It shares components with the Music widget (player bar frame, seek bar, cover grid, item rows) and the core hub player, so both look and behave alike where they overlap. Plus an `audiobookshelf` web widget declaration for adding podcasts, ebooks and library management                                                                                                                                                                                                                                                                                                      |
| D2  | Which capability the Listen widget binds to. `media.library` is music-shaped and has no listening position, chapters, narrators or series                                                                                            | **A new provider-neutral `spoken.library` capability** for audiobooks and podcasts, with each item's progress and chapters. `media.library` stays music. Music Assistant's own audiobook and podcast categories stay in the Music widget; Music Assistant could provide `spoken.library` later. Needs a catalog entry and SDK schema                                                                                                                                                                                                                                                                                                                                                                                                              |
| D3  | Whose listening the hub uses. One household account would mean a book heard in the kitchen does not resume on anyone's phone                                                                                                         | **One plugin instance per person, each acting as that person's own Audiobookshelf user, each with its own configured widget** ("Sam's books", "Alex's books") mapped to it (Jellyfin D5). Setup offers to add an instance for each family member. A shared household instance and restricted children's instances are the same thing with a different user. As with YouTube (design 5.2), there are no profiles: anyone at the screen may open anyone's app                                                                                                                                                                                                                                                                                       |
| D4  | Where it plays                                                                                                                                                                                                                       | **On the hub, through the core hub audio player** (Jellyfin D6), so listening carries on while the Listen widget is open or minimised and the doorbell pauses it; closing the widget stops the book. One audible source at a time ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md)): starting Alex's book pauses Sam's, and each instance syncs its own position                                                                                                                                                                                                                                                                                                                                                             |
| D5  | Keeping each person's position up to date                                                                                                                                                                                            | **Audiobookshelf playback sessions, as its own apps use.** Starting an item opens a session for that instance's user; the plugin syncs every 15 seconds while playing, and a pause or stop closes the session with the place, so the person can carry on from their phone and no session is left open; playing on opens another. Before playing on after a pause or a restart, it reads the server's position and plays from the most recent listening: another device's place, even when it is further back, if it was listened to there since. A place that is out of date is never written over a newer one (until then another device's place was only offered, and only when further on). Finishing the last chapter marks the item finished |
| D6  | Signing in and staying signed in. Since 2.26, apps sign in with a username and password and get a 12-hour access token and a 7-day refresh token, which rotates on every refresh. Admins can also create API keys that act as a user | **Owner's choice: one API key per person** ([API keys](#api-keys)), created by an admin in Audiobookshelf for that person's user, with no expiry or a long one. It acts with that user's permissions and library access only, does not rotate, and keeps working however long the hub is switched off. It is revoked by deactivating it in Audiobookshelf. The username-and-password flow with scheduled refresh was considered and is not used: it would need a new SDK operation for a plugin to save each rotated token, and the hub would sign out after a week switched off                                                                                                                                                                  |
| D7  | Spoken-word controls the hub player does not have for music                                                                                                                                                                          | **Playback speed (0.75× to 2×), skip back and forward, previous and next chapter.** Speed is per person and per item, kept with the hub queue while in progress. After a pause longer than a minute, including the doorbell, play resumes 5 seconds earlier. wherever music shows previous and next track (Now playing, the dock's controls), audiobooks and podcasts show skip back 10 seconds and forward 30 seconds instead, both configurable, and the Listen widget uses the same lengths. Recorded in [ADR-030](../adr/ADR-030-hub-audio-player.md)                                                                                                                                                                                         |
| D8  | Formats. Audiobookshelf transcodes files a client cannot play into HLS, which the media path excludes ([ADR-019](../adr/ADR-019-plugin-media-path.md))                                                                               | **Direct play only.** The plugin tells Audiobookshelf the hub plays MP3, M4A and M4B (AAC), Opus, Ogg Vorbis and FLAC, which covers nearly all audiobooks and podcasts. Anything else shows "Can't play this here". The media path's audio content types come from ADR-019 [the ADR](../adr/ADR-019-plugin-media-path.md)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| D9  | What the hub writes back to Audiobookshelf                                                                                                                                                                                           | **Listening sessions and finished state only.** Not from the native widget: bookmarks, ratings, adding or downloading podcast episodes, or editing anything, although a person's own account may allow them; those are done in the web widget or Audiobookshelf's apps                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D10 | Putting a wrong place right                                                                                                                                                                                                          | **A history per item, with a way back**. Audiobookshelf's own listening sessions on every device, and every place that moved from this hub, which Audiobookshelf does not record. Going back changes the person's place everywhere, and can itself be undone. It writes only the listening position, as D9 allows                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Manifest summary

| Field             | Value                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kinds             | `datasource`, `webwidget`                                                                                                                                                                                                                                                                                                                                  |
| Provides          | `spoken.library` (D2; state, queries, covers and audio)                                                                                                                                                                                                                                                                                                    |
| Consumes          | None                                                                                                                                                                                                                                                                                                                                                       |
| Commands          | `plugin.audiobookshelf.set-finished` (D5, D9) and `set-position` (D10), UI-only                                                                                                                                                                                                                                                                            |
| Command requests  | None. Playback goes through the core hub player and the `media.*` commands                                                                                                                                                                                                                                                                                 |
| Network           | The configured Audiobookshelf server only: the REST API and audio files for the datasource, and the server's origin for the web widget                                                                                                                                                                                                                     |
| Storage           | Yes: a size-capped cover cache, and the history of places (D10)                                                                                                                                                                                                                                                                                            |
| Runtime libraries | [`htmlparser2`](https://github.com/fb55/htmlparser2) (MIT), for this plugin only, to read description HTML ([Mapping](#mapping)); registered in [dependencies.yml](../dependencies.yml). Otherwise the SDK's REST client. Audiobookshelf's live updates use Socket.IO, which would need `socket.io-client`; the plugin polls instead ([Updates](#updates)) |

### Web widget declaration

| Field                 | Value                                                                                                                                                     |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Default name and icon | Audiobookshelf                                                                                                                                            |
| Start URL             | The instance's server URL, including any base path                                                                                                        |
| Scope                 | `domain`: the configured host only ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)). Podcast search runs on the server and needs no pop-up        |
| Sign-in               | A person signs in inside the view; the session lives in the instance's `persist:<instanceId>` partition (ADR-014). The plugin's API key is not used there |
| Media bridge          | `media: true` ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md)), so listening in the web UI joins the media session                  |
| Resume window         | 30 minutes, page within scope (web widgets in general)                                                                                                    |
| Hold                  | While playing (the T3 default)                                                                                                                            |
| Pop-ups, downloads    | Denied (ADR-010 default)                                                                                                                                  |
| Offered for           | Adult instances only, so a child cannot sign out of the web UI and into another account                                                                   |

## Responsibilities

| Concern                                                          | Owner                                                      |
| ---------------------------------------------------------------- | ---------------------------------------------------------- |
| Talking to Audiobookshelf, mapping its data to the schemas       | This plugin                                                |
| Storing each person's API key encrypted (D6)                     | Core credential store (ADR-014)                            |
| Opening, syncing and closing playback sessions (D5)              | This plugin, from position updates the core passes on      |
| Cover cache                                                      | This plugin                                                |
| Libraries, downloaded episodes, each person's listening progress | Audiobookshelf (the hub never holds a copy as its own)     |
| The hub queue, position, speed and the audio element (D4, D7)    | Core hub player and the renderer                           |
| One configured widget per instance, mapped to it (D3)            | Core settings (Jellyfin D5)                                |
| Audible-source rule, interrupts, Now playing                     | Core media session (design 4.6, ADR-022)                   |
| Listen widget rendering; components shared with the Music widget | T1 Listen widget and shared media components in `apps/ui`  |
| The `audiobookshelf` web view, its scope and its session         | Shell (generic T3 behaviour; this plugin only declares it) |

## Capabilities

### `spoken.library` (D2)

The shared contract is provider-neutral and is defined in `packages/sdk` when implementation
starts. This section says what Audiobookshelf fills in.

Published state: whose library it is (the instance's display name, for the widget's heading), the
categories the user can see (`audiobook`, `author`, `series`, `podcast`), and features (whether
search is available).

Queries (ADR-020):

| Query             | Purpose                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `spoken.home`     | Continue listening (most recent first), next in series, newest podcast episodes, recently added                               |
| `spoken.list`     | Audiobooks, authors, series or podcasts, paged and sorted (title, author, added, recently listened); finished as a filter     |
| `spoken.item`     | An audiobook with chapters and progress; an author's or series' books in order; a podcast's downloaded episodes, newest first |
| `spoken.search`   | Text search across books, authors, series, podcasts and episodes, as people say them ([Searching](#searching))                |
| `spoken.play`     | Opens a listening session for an item: its tracks as media refs with start offsets, its chapters and the server's position    |
| `spoken.resume`   | Before a paused item plays on: the hub's place, or the server's when it was listened to elsewhere since (D5)                  |
| `spoken.history`  | Where an item was listened to: sessions on every device, and places that moved from this hub (D10)                            |
| `spoken.progress` | Notification from the core of position, pause and stop for the playing item, which the plugin syncs (D5)                      |

An audiobook carries its title, authors, narrators, series and sequence, duration, cover refs,
chapters (title, start and end in seconds) and progress (position, finished, last listened). An
episode carries its podcast, title, publication date, duration, a plain-text description and
progress. Covers and audio reach the renderer only through the media path (ADR-019).

## User experience

### Configured widgets, one per person (D3)

- Setup adds one instance per person from that person's API key, and reads their name from
  Audiobookshelf. Each instance creates a configured widget named after them ("Sam's books"), renameable, with an initial or
  chosen picture so it is recognisable in the dock. Any of them can be pinned under **Settings ›
  Dock**; all appear in **Apps**.
- A household instance (a shared account for listening together) and children's instances
  (restricted users) are added the same way.
- Anyone may open anyone's app; there are no profiles (design 5.2). The heading always says whose
  it is, and so does Now playing, so nobody moves someone else's place by accident.

### Listen widget

```text
+--------------------------------------------------------------+
| Sam's books   Home  Books  Authors  Series  Podcasts    [⌕]  |
+--------------------------------------------------------------+
| Continue listening                                           |
| [cover  63%]  The Hobbit · Chapter 7 · 4 h 12 min left       |
| [cover  12%]  Dune · Chapter 2 · 19 h left                   |
| [art    40%]  The Kitchen Podcast · Ep 112 · 29 min left     |
| Newest episodes                                              |
| [art] Science Weekly · Today · 34 min                        |
| Next in series                                               |
| [cover] The Two Towers                                       |
+--------------------------------------------------------------+
| [cover] The Hobbit · Ch 7 · 12:40 left in chapter            |
| ⟲10   >||   30⟳     1.25×     |< chapter >|                  |
+--------------------------------------------------------------+
```

- **Home** puts progress first: what this person is part-way through, with time left, then next
  in series, newest episodes of followed podcasts, and recently added.
- **Books, Authors, Series:** covers in a grid; a series lists its books in order with finished
  marks. **Podcasts:** each show opens to its downloaded episodes, newest first, with progress and
  finished marks.
- **Item:** an audiobook shows its cover, authors, narrators, series, length and chapters, with
  **Continue from 3 h 12 min** or **Play from the start**, and a chapter list to jump to. An
  episode shows its description and **Play**. Every item offers **Mark as finished** or **Mark as
  not started** (D9).
- **Carrying on:** there is one place to continue from, wherever the book was last listened to.
  **Continue**, and **Play** in Now playing and the dock, ask the server first (at most 5 seconds).
  A chapter from the list and **Play from the start** are the person's own choice and win.
- **The player bar while paused** follows the phone: when the widget opens and every minute. Skips,
  chapter buttons and the seek bar check first, and when the bar was behind they only update it and
  say so ([ADR-030](../adr/ADR-030-hub-audio-player.md), "Taps while paused").
- **History** (D10), from an item and from the player bar: each session with its device, when, from
  where to where and how long, and each place that moved from this hub: a jump of a minute or more
  (several skips within a minute are one), a move to another device's place, another device's place
  the hub replaced, one cleared, and one put back. **Go back to 50:00** puts the place there (before a
  change, or where a session ended) for every device, without starting to play; what it replaces
  joins the list. While the server is away only this hub's changes show, and nothing can be put back.
- **Player bar** (D7), at the bottom of the widget within reach: the item and its current chapter
  with the time left on top, then the progress bar beside skip back and forward (10 and 30
  seconds by default, under **Settings › Media**), play or pause, and **More**. More lays
  previous and next chapter, speed and history over the bar. The progress bar is the chapter,
  with the whole book's progress beneath. In a narrow bar the buttons go below the progress.
- **Search:** one box with the on-screen keyboard; results grouped by kind. Coming back to the app shows the last
  search again.
- Durations, dates ("Today") and times use Temporal and `Intl` (ADR-007); layout uses logical CSS
  properties; touch targets follow the reach-zone sizes (ADR-015).

### Shared with the Music widget

| Shared                                                                                                          | Listen-only                                                        |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Player bar frame, seek bar, volume, cover grid, item rows                                                       | Speed, chapter controls, chapter list                              |
| The core hub player, Now playing and the dock's controls, which show skip back and forward for spoken word (D7) | Progress-first home, "time left", finished marks, continue prompts |
| Search box with the on-screen keyboard, paging, artwork loading                                                 | Whose app it is, in the heading and in Now playing                 |

### Listening on the hub

- Listening carries on while the Listen widget is open or minimised; Now playing and the dock show
  the book or episode, its chapter and whose it is ("The Hobbit · Sam"), and control it. Paused,
  it stays in Now playing until the widget closes or two hours pass. Closing the widget, clearing
  it from Now playing, or the two hours ending it: its place is saved, its session closed and the
  hub forgets it, unless another Listen widget, open or minimised, shows the same person's
  library. Unlike Music Assistant, which can play through the hub without its widget, a book
  needs its widget.
- It is a hub source ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md)):
  starting it pauses whatever else had sound; the doorbell pauses it and resumes it 5 seconds
  earlier (D7). MQTT `media.pause` and `media.play` reach it like any hub media.
- Starting another person's book stops the first person's session at its current position, which
  is synced first.
- Spoken word does not hold the view, as music does not; Now playing keeps it reachable.

### Holding and resuming

- When minimised or replaced, the widget is kept for 24 hours (design 4.2, "Video and music") with
  its tab, open item and scroll position. Listening position belongs to Audiobookshelf and the hub
  player, not the widget.
- After a restart the hub player keeps the item and position but does not start playing by
  itself; the next **Play** checks the server first (D5).

## Commands

No new commands beyond the core's: playback uses the `media.*` commands on the hub player
([ADR-030](../adr/ADR-030-hub-audio-player.md)), including `media.rate` for speed (`ui` only), with their existing exposure.

| Command                              | Arguments                                             | Exposure | Behaviour                                                                        |
| ------------------------------------ | ----------------------------------------------------- | -------- | -------------------------------------------------------------------------------- |
| `plugin.audiobookshelf.set-finished` | `instanceId`, `item` (book or episode), `finished`    | `ui`     | Marks the item finished, or clears its progress so it starts over                |
| `plugin.audiobookshelf.set-position` | `instanceId`, `item` (book or episode), `positionSec` | `ui`     | Puts the place back to one from the history (D10), and notes the one it replaced |

- Ids carry the instance prefix (ADR-020).
- They need no local confirmation: they change listening progress and are reversible.

## Configuration

### Plugin instance

Per plugin instance (stored in `instanceSettings`). The API key is a credential: stored under
ADR-014, sent only in `hello`, and never logged.

Required:

- **Server URL**, including any base path, for example `https://books.example.lan`.
- **API key** (credential, D6), created by an admin under **Settings › Users › API Keys** (the official guide) for this
  person's user. Settings show the user it acts as, read from Audiobookshelf, so a key for the
  wrong person is noticed.
- **Configured widget name and picture**, defaulting to the Audiobookshelf user's name ("Sam's books").

Optional:

- **Default playback speed** (default 1×). Skip lengths are a household setting under
  **Settings › Media** (D7), not per instance.
- **Cover cache size** (default 200 MB, shared by all instances on one server).
- **Refresh interval** for libraries and newest episodes (default 15 minutes).

### Recommended Audiobookshelf setup

Documented in the setup wizard; these are changes the administrator makes in Audiobookshelf, not Family
Hub.

- **Everyone uses their own account,** the same one as on their phone, so progress follows them.
  The plugin uses only reads and listening progress, whatever else the account may do.
- **One API key per person** (D6), named for the hub and the person (for example "Skyhold ·
  Sam") and associated with that person's user, with no expiry or a long one. Never associate a
  hub key with an admin user.
- **Children** get their own restricted users: only their libraries, and **Can access explicit
  content** off. The hub adds no filtering of its own.
- **Disconnecting the hub:** deactivate or delete that person's key in Audiobookshelf. Removing
  the instance from the hub deletes the key from the hub, but the key itself stays in
  Audiobookshelf until an admin removes it.
- **Podcasts:** turn on automatic episode downloads for shows people listen to on the hub; the
  hub plays only downloaded episodes.

## Integration

### API

Audiobookshelf REST API, authenticated with `Authorization: Bearer <API key>`.
Official references: the
[authentication changes in 2.26](https://github.com/advplyr/audiobookshelf/discussions/4460),
[API keys](https://audiobookshelf.org/docs/documentation/server-management/api-keys/), the
[release notes](https://github.com/advplyr/audiobookshelf/releases), and the
[API reference](https://api.audiobookshelf.org/), which says it is out of date and no longer
maintained. The endpoints below must be checked against the pinned server's source before
implementation; tests record responses from it.

**Supported versions.** Minimum **Audiobookshelf 2.37.1**. 2.26.0 introduced API
keys, 2.33.1 made them respect a disabled user, and 2.37.0 accepts them on the WebSocket. The
plugin reads `GET /status` before anything else and reports `down` with a reason below the minimum.
Version 3 works too: it no longer takes the tokens that users had before 2.26, but API keys stay.
Its new web page has not been tried as [a web widget](#web-widget-declaration).

| Purpose                  | Endpoint                                                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Reachability and version | `GET /status`                                                                                                                                |
| Identity and permissions | `GET /api/me` (user, library access, listening progress)                                                                                     |
| Libraries                | `GET /api/libraries`                                                                                                                         |
| Lists and filters        | `GET /api/libraries/{id}/items` (`limit`, `page`, `sort`, `desc`, `filter`, `minified`, `collapseseries`)                                    |
| Authors and series       | `GET /api/libraries/{id}/authors`, `GET /api/libraries/{id}/series`                                                                          |
| Home shelves             | `GET /api/libraries/{id}/personalized`; `GET /api/me/items-in-progress`                                                                      |
| Search                   | `GET /api/libraries/{id}/search` (`q`, `limit`)                                                                                              |
| One item                 | `GET /api/items/{id}` (`expanded=1`, with chapters, or a podcast's episodes)                                                                 |
| Covers                   | `GET /api/items/{id}/cover` (`width`, `format`)                                                                                              |
| Start playing (D5)       | `POST /api/items/{id}/play`, `POST /api/items/{id}/play/{episodeId}` (device info, supported MIME types, `forceDirectPlay`)                  |
| Session sync and close   | `POST /api/session/{id}/sync` (`currentTime`, `timeListened`, `duration`), `POST /api/session/{id}/close`                                    |
| Progress                 | `GET /api/me/progress/{id}[/{episodeId}]`, `PATCH /api/me/progress/{id}[/{episodeId}]` (`isFinished`, D9; `currentTime` and `progress`, D10) |
| History (D10)            | `GET /api/me/item/listening-sessions/{id}[/{episodeId}]` (`itemsPerPage`, `page`)                                                            |
| Audio files              | The `contentUrl` of each track the play response returns                                                                                     |

### API keys

Each instance uses one API key (D6). Audiobookshelf API keys are JWTs that refer to a key record
on the server; requests made with one run as its associated user, with that user's permissions
and library access. Only admins can create them, the full key is shown once, and a key can be
deactivated without being deleted.

- **On start,** the plugin calls `GET /api/me` with the key, to confirm it works and to read the
  user's name and permissions. Settings show that user. A key whose user is `root`, or has
  administrator rights (`admin`), triggers an admin-only health warning: the service stays `ok`,
  and the admin remote can see the warning in Health, but it does not appear on the panel. A
  person's own user may have administrator rights; the warning then says the hub needs only
  listening access, not that the key belongs to someone else.
- **Expiry:** if the key has an expiry, the plugin reads it from the key and shows a standing
  health warning from 30 days before ("Sam's Audiobookshelf key expires on 12 March"). A key
  without an expiry needs nothing.
- **Rejected key** (401): deactivated, deleted, expired or its user disabled. The instance
  reports `down` with "Sam's Audiobookshelf key no longer works", and Sam's app says where to
  replace it. Replacing a key is plugin configuration, behind the settings PIN when one is set.
  Other instances are unaffected.
- **Hub switched off:** nothing to do. The key keeps working, however long the hub is off.
- **Backups:** the key is a credential and follows ADR-014: included only in a backup made with
  a passphrase, and otherwise asked for again on restore. A restored key still works unless it
  was deactivated meanwhile.

### Playback

1. **Play** asks the core hub player to play an item; the core asks the plugin (`spoken.play`).
2. The plugin opens a session (`/play`) with the MIME types the hub plays (D8) and without
   `forceDirectPlay`, which would make the server skip its own format check. The response lists
   the item's audio tracks with start offsets and content URLs, its chapters, and the server's
   position (its `startTime`), which is where playback starts unless the hub asks for another
   place (D5).
3. The plugin issues one media ref per track, served with byte ranges from the content URL, and
   the hub player plays them as one continuous book: the seek bar, chapters and position are in
   book time, not track time.
4. Position reports reach the plugin, which syncs the session every 15 seconds while playing and
   closes it on pause, on stop or when another item starts (D5), so no session stays open while
   nothing plays. The pause is sent at once, and the element's exact place after it is written to
   the person's progress. Playing on opens a new session for the same tracks, which stay served
   while paused. A session with nothing new to say is closed without a position, because
   Audiobookshelf stores whatever position it is given. A stop that arrives with no session open
   (the plugin restarted meanwhile) is still written to the person's progress.
5. **Playing on after a pause or restart** asks the plugin (`spoken.resume`), which reads
   `GET /api/me/progress`. The server's place has changed when it is not the one the hub last sent
   or read; then playback starts there, unless the hub also has a newer place that could not be
   sent. A book finished elsewhere starts again. The hub player saves the last place exchanged, so
   this works after a restart. Playing on after the doorbell asks too, however short the
   interruption.
6. If the response offers only a transcode (an HLS playlist), the plugin closes the session and
   the widget shows "Can't play this here".

### Mapping

- **Ids:** Audiobookshelf library item ids; an episode's id is `<itemId>/<episodeId>`. Author and
  series ids as Audiobookshelf gives them.
- **Covers:** refs are `<itemId>:<size>`, mapping `small`, `screen` and `full` to widths 240, 720
  and 1440. No Audiobookshelf URL reaches the renderer.
- **Audio:** refs are opaque and issued per session; they never encode a token, and are forgotten
  when the session closes.
- **Progress:** `currentTime`, `isFinished` and `lastUpdate` map to `progress`.
- **Descriptions:** podcast episode descriptions are HTML; the plugin reduces them to plain-text
  paragraphs with an HTML parser (`htmlparser2`), not patterns, because the server's HTML is
  untrusted. Script and style content is dropped; links are shown as text, never followed.

### Updates

Audiobookshelf pushes changes over Socket.IO, which needs a client library the plugin does not
add (design section 11). The plugin polls instead:

- the person's progress every minute while their session is open, and when their app opens an
  item, so listening on a phone shows up;
- library shelves and newest episodes on the refresh interval.

### Searching

Audiobookshelf finds a text only as it is written, in a title or in a name: "HG Wells" does not find "H. G. Wells",
nor "Emma by Jane Austen" the book. For an author it finds the author and none of the books. So the plugin:

- looks for the words as they are, and if that finds nothing, for up to three of them, of three letters or more, one by
  one. The longest is first. What one of them finds counts when its title, authors, series and podcast have all the
  words;
- takes initials for one word, leaves out small words such as "by" and "the", and makes no difference between one and
  several. Words that are spelled much alike count when nothing has the words themselves;
- adds the books of an author when exactly one is meant.

What it finds comes without the number of episodes of a podcast, so the app does not say how many there are.

### Data flow

Audiobookshelf → plugin (fetch, cover cache) → SDK boundary → core (validation, hub player) →
Listen widget and Now playing. Categories flow as `state.update`; browsing, search and sessions as
`capability.query` (ADR-020); covers and audio through the media path (ADR-019). Position flows
back from the core to the plugin, which syncs the session. The `audiobookshelf` web widget talks to Audiobookshelf directly in its
own view and partition.

## Privacy

- Each person's app shows their own library and progress, and anyone at the screen can open it
  (design 5.2). The heading and Now playing say whose it is. People who do not want that keep
  their account off the hub.
- Personal accounts may have more rights than the plugin uses, and an API key carries all of
  them. Keys are protected like any credential (ADR-014), never shown again after entry, and can
  be deactivated in Audiobookshelf at any time.
- Over MQTT, only the core's existing now-playing sensor publishes, so a title playing on the hub
  is visible to MQTT consumers. Whose it is is not published.
- The history of places that moved from this hub (D10) is in the instance data directory: ids, positions and
  times only, at most 20 per item and 500 in all, for 90 days. It belongs to one Audiobookshelf user and is emptied when the instance is
  given another's key. It is not backed up, and removing the instance leaves it on disk.
- The cover cache lives in the instance data directory, is size-capped, is cleared when the
  instance is removed, and is not backed up.
- Logs record endpoints, ids and timings, never titles, usernames or keys.

## Failure behaviour

Health states are the core's `ok | degraded | down` ([design 5.4](../skyhold.md#54-protocol-and-supervision)).

| State      | Examples                                                                     | Behaviour                                                                                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | Server unreachable or restarting; a session sync fails                       | Browsing shows cached covers and fails softly with "Audiobookshelf unavailable"; a track already streaming plays on; unsent progress, including a pause, is kept in memory and synced on reconnect unless the person has since listened elsewhere; Play uses the hub's place when the server does not answer; reconnects with backoff |
| `down`     | API key rejected, deactivated or expired; user disabled; unsupported version | Reports `down` with a reason. That person's app says where to replace the key. It does not retry until the key changes. Other people's instances and the rest of the hub are unaffected                                                                                                                                               |

- Being unreachable never counts as a rejected key; the plugin tries again when the server
  returns.
- If a session sync is refused because the session has gone (for example a server restart), the
  plugin opens a new session at the current position.
- An item deleted in Audiobookshelf while queued is skipped with a short message.
- The `audiobookshelf` web widget fails independently, as any T3 view (design 9).

## Implementation notes

Checked against a fake server
([`test/fake-abs.ts`](../../plugins/audiobookshelf/test/fake-abs.ts)) whose responses follow
Audiobookshelf's server source at 2.38.0 (`LibraryController`, `LibraryItemController`,
`MeController`, `PlaybackSessionManager`, `PlaybackSession`, and the book, podcast, episode and
user JSON). On 30 December 2026 the plugin was also checked against real servers of versions 2.38.0
and 3.0.1 on a development machine, with the same results on both: browsing, searching, playing, the place on
the server, the history, and marking as finished. The shell showed the libraries of both.

- **Code:** [`plugins/audiobookshelf`](../../plugins/audiobookshelf/) (REST client, mapping,
  sessions, plugin), the schemas in
  [`packages/sdk/src/spoken.ts`](../../packages/sdk/src/spoken.ts), the hub player's
  `spoken.library` items in
  [`packages/core/src/services/hub-player.ts`](../../packages/core/src/services/hub-player.ts), and
  the Listen widget in [`apps/ui/src/widgets/listen`](../../apps/ui/src/widgets/listen/).
- **`spoken.progress`** is a capability query that the hub player sends without waiting for it;
  it always answers, and a failed sync is kept in memory. A close or progress write that fails
  while the server is unreachable is kept (at most 20) and sent when the server answers again.
- **Direct play:** the plugin does not send `forceDirectPlay`. In the server's source it makes the
  server direct-play whatever the format, so an unsupported file would fail in the renderer
  instead of showing "Can't play this here". A session that comes back as a transcode, or with
  a track the hub does not decode (an ALAC M4B, for example), is closed again at once.
- **The configured widget's name** comes from the instance's `widgetName` setting ("Sam's
  books"), not from Audiobookshelf: templates are sent in `hello`, before the plugin has talked to
  the server. The SDK lets `widgets` be a function of the instance's settings for this. The
  widget's heading and Now playing show the Audiobookshelf user name. Setup does not yet offer to
  add an instance per family member; instances are added on the admin remote's Configuration
  page.
- **Warnings:** an administrator's key is reported with `ok` status and an admin-only reason, so it
  does not degrade an otherwise-working service or appear on the panel. A key expiring within
  30 days, read from the key's `exp`, remains `degraded` with the warning as its reason, shown on
  the panel, and nothing of it counts as out of date. When both apply, only the expiry is reported, so
  the admin note never hides it. Connectivity failures and rejected keys also remain visible on the panel.
- **Mark as finished** is the plugin's `set-finished` command. The Listen widget offers it when
  the item's provider declares a `plugin.<id>.set-finished` command, so it stays provider-neutral.
- **Settings** as built: `url`, `widgetName` ("Audiobooks"), `child` (no web widget), `defaultRate`
  (1, from 0.75 to 2), `coverCacheMb` (200, per instance rather than shared by instances on one
  server), `refreshMinutes` (15), `queryTimeoutSec` (8, from 2 to 9) and `deviceName` ("Family
  Hub"). The credential is `apiKey`. The session device id is `skyhold-<instanceId>`.
- **Core changes:** `media.enqueue` takes an optional `startSec` for the hub player, which the
  Listen widget uses for **Play from the start** or a chapter; and
  `media.seek` accepts up to a week instead of a day, for long books.

## Future work

- An in-house Socket.IO client for live progress updates instead of polling (2.37.0 accepts API
  keys on the socket).
- Signing in with a username and password instead of an admin-created key, if that ever matters
  more than simplicity. It needs scheduled token refresh and a new SDK operation for a plugin to
  save each rotated refresh token, and signs the hub out after the server's refresh token
  lifetime (7 days by default) switched off.
- A sleep timer ("stop at the end of this chapter").
- Bookmarks, and downloading a show's newer episodes from the hub, as plugin commands.
- `spoken.library` from Music Assistant, so its audiobooks and podcasts can move to the Listen
  widget.
- Ebooks in a native reader (shared with the Jellyfin proposal's reader).
- `widget.open` on a book, for Home Assistant automations, and "carry on with Sam's book" by voice. Opening
  the app on a search by voice is built ([Seneschal plugin](seneschal.md#searching-music-and-books)).

## Definition of done

- [x] Decisions D1 to D9 settled; ADR-029 and ADR-030 accepted; `spoken.library`
      in the catalog.
- [x] `spoken.library` schemas, queries and validators in `packages/sdk`.
- [x] Plugin document approved.
- [x] Each person's instance connects with their own API key, shows the user it acts as, warns
      for an admin user, and creates a configured widget named after them (the name comes from
      the instance's `widgetName` setting; see the notes).
- [x] A rejected key reports `down` for that person only, with where to replace it; an expiring
      key warns from 30 days before.
- [x] The Listen widget shows continue listening with time left, browses books, authors, series
      and podcasts, and searches.
- [x] A multi-file audiobook plays as one book with chapters, speed and skip controls, and keeps
      playing while the widget is open or minimised; closing it stops the book.
- [x] Position syncs while playing; a book left on the hub resumes at the same place in the
      person's own Audiobookshelf app, and playing on from the hub starts at a place reached on
      a phone since (against the fake server only).
- [x] Starting a second person's book pauses and syncs the first.
- [x] Listening is a hub source: the doorbell pauses it and resumes it 5 seconds earlier (the
      hub player's existing behaviour, ADR-030).
- [x] Now playing and the dock show skip back and forward for a book or episode, with the lengths
      from **Settings › Media**, and previous and next track for music.
- [x] An item in an unsupported format shows "Can't play this here" without a stuck session.
- [x] The `audiobookshelf` web widget is declared within its `domain` scope, for adult instances
      only (not opened in Electron yet).
- [x] No API key reaches the renderer or the logs; no Audiobookshelf URL reaches the renderer.
- [x] Tests run against a fake Audiobookshelf server with no real keys or personal libraries in
      fixtures. Its responses are shaped from the server's source (2.38.0), not
      recorded from a running server.
- [x] Checked against real Audiobookshelf instances (2.38.0 and 3.0.1), apart from the web widget.
