# Music Assistant Plugin

The canonical requirements are in [the design](../skyhold.md#46-media-session-and-casting);
this document adds provider-specific detail. Keep shared capability contracts provider-neutral;
put only this provider's behaviour here.

## Purpose

[Music Assistant](https://www.music-assistant.io/) is the household's music server. It combines
music sources (local files, streaming services, radio, podcasts and audiobooks) into one library
and plays them on the house's speakers (Sonos, Google Cast, AirPlay, Squeezelite, Sendspin, DLNA
and others), including grouped speakers. This plugin lets the hub be a remote control for it:

- browse and search the Music Assistant library from the hub, with artwork;
- choose a speaker, including the hub itself, and play, queue and control music on it;
- see what is playing on the house's speakers.

The hub plays Music Assistant audio itself through the DLNA cast target (ADR-008): Music
Assistant discovers the hub's renderer as one of its players (spike S7). This plugin does not
stream audio. It sends Music Assistant commands, and the DLNA plugin feeds the hub's media
session as for any other cast.

The Music widget is native T1 UI bound to capabilities, not to Music Assistant. Another provider,
for example a later Jellyfin music provider, could replace this plugin without changing the
widget. Music Assistant's API, roles and player model stay in this document.

## Status

Built (v1); see [Implementation notes](#implementation-notes). D1 and D2 are recorded in
[ADR-021](../adr/ADR-021-media-players-and-commands.md).

| #   | Decision                                                                                                                                      | Decision (approved)                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Controlling other speakers needs a provider-neutral way to list them and their state. Add a capability, or keep it inside `media.library`?    | A new `media.players` capability ([below](#capabilities)), separate from the library so a provider can offer one without the other. Needs an ADR and a catalog entry                                                                                                                                                                                                                                |
| D2  | How the UI controls a Music Assistant player: plugin commands (ADR-011) or core commands?                                                     | Core, provider-neutral commands: an optional `player` argument on the existing `media.*` commands, plus new `media.next`, `media.previous`, `media.enqueue`, `media.shuffle` and `media.repeat` ([Commands](#commands)). Needs an ADR                                                                                                                                                               |
| D3  | MQTT reach for speaker control                                                                                                                | None in v1. New commands are UI-only, and an MQTT `media.*` request with a `player` argument is refused. Home Assistant already controls Music Assistant players through its own integration, so the hub adds nothing there                                                                                                                                                                         |
| D4  | Should **Now playing** in the ambient view and dock show a room speaker (for example the kitchen speaker) when the hub itself is not playing? | Yes, for one configured **room player**. It appears in Now playing with play and pause, but it is not the hub's media session: it does not hold the view, and the doorbell does not pause it (a Home Assistant automation can). When the room player or the hub is a member of a speaker group, Now playing shows the group ([Now playing](#now-playing-ambient-view-and-dock)). Changes design 4.6 |
| D5  | Which Music Assistant account the hub uses                                                                                                    | A dedicated account with the **User** role, limited to the speakers the hub may use ([Recommended setup](#recommended-music-assistant-setup))                                                                                                                                                                                                                                                       |
| D6  | Sendspin, Music Assistant's own player protocol, as an alternative to DLNA for playing on the hub                                             | Not in v1. DLNA is the accepted route (ADR-008) and also serves Home Assistant and phones. Revisit after spike S7 ([Future work](#future-work))                                                                                                                                                                                                                                                     |

## Manifest summary

| Field             | Value                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| Kinds             | `datasource`                                                                                   |
| Provides          | `media.library` (state, queries and artwork), `media.players` (D1, ADR-021)                    |
| Consumes          | None                                                                                           |
| Command requests  | None. Playback control goes through core `media.*` commands that the core routes to the plugin |
| Network           | The configured Music Assistant server only (WebSocket API and image proxy)                     |
| Storage           | Yes: a size-capped artwork cache                                                               |
| Runtime libraries | None. The WebSocket client built into Electron's Node.js and plain `fetch`                     |

Music Assistant publishes a Python client (`music-assistant-client`) and a TypeScript frontend,
but no supported JavaScript client library. The plugin uses about twenty commands, so hand-written
request functions and types avoid a runtime dependency (design section 11). Tests check them
against recorded responses from the pinned server version.

## Responsibilities

| Concern                                                            | Owner                                                   |
| ------------------------------------------------------------------ | ------------------------------------------------------- |
| Talking to Music Assistant, mapping its data to the schemas        | This plugin                                             |
| Artwork cache                                                      | This plugin                                             |
| Queues, playback, grouping and the player list                     | Music Assistant (the hub never holds a copy as its own) |
| The hub's own playback (audio element, media session)              | DLNA cast target and the core media session             |
| Which player the Music widget controls, the configured room player | Core (widget snapshot and instance settings)            |
| `media.*` commands, exposure and routing                           | Core command registry (design 4.1)                      |
| Music widget and Now playing rendering                             | T1 Music widget and Now playing element in `apps/ui`    |

Music Assistant stays authoritative for playback: the plugin reports what it says and sends it
commands. The hub's state holds only the last reported player state, for display.

## Capabilities

The shared contracts are provider-neutral and are defined in `packages/sdk` when implementation
starts, as `photos` is. This section says what Music Assistant fills in.

### `media.library`

Published state: the categories the provider has (artists, albums, tracks, playlists, radio,
podcasts, audiobooks) and its features (for example whether search covers streaming services).

Queries (ADR-020):

| Query          | Purpose                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `media.list`   | One category, paged and sorted (name, recently added, recently played), favourites only as a filter                     |
| `media.item`   | One item with its children: an album's tracks, an artist's albums and tracks, a playlist's tracks, a podcast's episodes |
| `media.search` | Text search across categories, library only or including the provider's sources                                         |
| `media.recent` | Recently played items, for the widget's home                                                                            |

Items carry an id, kind, name, artists, album, duration, artwork refs by size and a playable
flag. Artwork reaches the renderer only through the media path (ADR-019).

### `media.players` (D1, ADR-021)

Published state: each player the hub may control, with:

- id, name, provider type (for an icon: speaker, group, the hub), availability;
- playback state (`playing`, `paused`, `idle`), current item (title, artists, album, artwork
  ref), duration, and position with the time it was measured, so the UI can advance it locally;
- volume (0 to 100), muted, shuffle, repeat (`off`, `one`, `all`);
- group: whether it is a group and its members; and `activeGroup`, the player it is currently
  playing as part of (the group it is a member of, or the speaker it is synced to), if any.
- `controls`: whether its current source accepts next, previous and seek. They act on the Music
  Assistant queue, so a player showing another source (for example a cast from a phone) has
  none; next needs a following item or repeat all, and seek needs a known duration.
- `ownSource`: true only when the player names a Music Assistant queue as its source and that
  queue is in use, so not for a cast from a phone or a Spotify Connect source. The core uses it,
  from any provider, to tell whose stream an audio cast on the hub is (`media.castSource`).

Query `media.queue` pages through a player's queue.

The hub's own DLNA renderer appears here too, as Music Assistant lists it. The plugin marks it as
the hub when its id matches the configured [hub player](#plugin-instance).

## User experience

### Music widget

```text
+------------+-------------------------------------------------+
|            | Recently played                                 |
|            | [art][art][art][art][art]                       |
| Home       | Playlists                                       |
| Artists    | [art][art][art][art][art]                       |
| Albums     +-------------------------------------------------+
| Playlists  | [art] Song title        [|<<][>||][>>|][vol][▯▯] |
| Search     |       on Kitchen speaker                        |
+------------+-------------------------------------------------+
```

- **Browse:** Home (recently played, playlists and favourites), Artists, Albums, Playlists,
  Radio, Podcasts and Audiobooks, showing only the categories the library has. Lists page as they
  scroll; artwork loads as it comes into view. Touch targets follow the reach-zone sizes
  (ADR-015).
- **Search:** one box across all categories, with the on-screen keyboard; results grouped by
  kind. Words are found as people say them ([Searching](#searching)). Coming back to the app
  shows the last search again.
- **Item:** an album, artist, playlist or podcast opens to its tracks or episodes. Each playable
  item offers **Play**, **Play next** and **Add to queue** as visible buttons, never only through
  a long press. **Play** on a track in an album or playlist plays that collection from that
  track.
- **Player bar:** stays at the bottom of the widget, within reach of the person using it, with
  the current item and where it plays, then previous, play or pause, next, volume and **Playing
  on**, all icons on one line. Volume lays a slider over the bar until closed or a press elsewhere.
- **Playing on:** lists the players the hub may use, with what each is playing. The default is
  the configured room player, or the hub. Choosing one changes where the next **Play** goes; it
  does not move music already playing. Groups appear as one player.
- **Now playing view:** tapping the player bar shows large artwork, a progress bar to seek,
  shuffle, repeat and the queue, where an item can be played or removed.
- **Unavailable players** are listed but greyed with the reason Music Assistant gives.
- Durations and times use `Intl` (ADR-007); layout uses logical CSS properties.

### Now playing (ambient view and dock)

Design 8.1 shows the hub's media session. With D4, Now playing also shows Music Assistant music
reaching this room, including through a speaker group.

Music Assistant can group speakers into one virtual output: a group player, or speakers synced
to a leader. The speaker in the room, or the hub itself, is then a member of something else that
is playing. A player's **effective player** is its `activeGroup` when it has one, and otherwise
the player itself.

Now playing chooses the first of:

1. The hub player's effective player, when that is playing or paused. When the hub is one of the
   speakers in a group, Now playing shows the group's music and name, not just the stream the
   DLNA renderer receives.
2. Any other playback in the hub's media session, such as a cast from a phone or a video.
3. The room player's effective player, when that is playing or paused.

- It shows the artwork, title and the effective player's name; for a group, the members in this
  room too, for example "Downstairs · Kitchen speaker and this hub".
- Play and pause act on the effective player, so they pause the whole group, as Music
  Assistant's own apps do.
- Tapping it opens the Music widget on the effective player.
- It follows changes as Music Assistant reports them: a speaker joining or leaving a group, or a
  group starting or stopping.
- When the hub user cannot see the group player (it is outside the account's player filter), Now
  playing shows the member's own state, and its controls act on the member.
- **Doorbell.** The doorbell pauses the hub's own playback through the DLNA renderer, as for any
  cast; it does not pause the group. What Music Assistant does when one member's renderer pauses
  (pause the group, or drop the member) is checked in spike S7. The intended result is that only
  the hub goes quiet, and it rejoins the group when the interrupt ends.

### Holding and resuming

- The Music widget holds the view while it is open and touched within the hold period. Music
  playing, on the hub or elsewhere, does not hold the view; Now playing keeps it reachable from
  the ambient view and the dock.
- When minimised or replaced, the widget is kept for 24 hours (design 4.2, "video and music"),
  with its tab, list or search, scroll position and chosen player. Playback position is Music
  Assistant's and needs no snapshot.

## Commands

Approved with D2 and D3 and listed in the design's v1 exposure table
([design 4.1](../skyhold.md#41-state-and-commands)); the contract is
[ADR-021](../adr/ADR-021-media-players-and-commands.md). All are provider-neutral core commands. The core routes a command with
a `player` argument to the provider of that `media.players` id, and one without it to the hub's
media session.

| Command                                                 | Arguments                                                                                        | Exposure                                             | Behaviour                                                                                                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `media.play`, `media.pause`, `media.stop`, `media.seek` | Existing arguments, plus `player?`                                                               | `ui`, `mqtt` (unchanged); with `player`, `ui` only   | On a player: resume, pause, stop, seek to seconds                                                                                                                                                            |
| `media.volume`                                          | `player`, `level` 0 to 100 or `muted`                                                            | `ui` ([ADR-036](../adr/ADR-036-sound-categories.md)) | Set the player's own volume, or mute. The hub's own Media volume is `audio.volume`                                                                                                                           |
| `media.next`, `media.previous`                          | `player?`                                                                                        | `ui`                                                 | Skip in the queue. Without `player`, skip [what plays on the hub](../../packages/core/README.md#skipping-and-muting): when that is a queue of this service, the queue itself, for every speaker of its group |
| `media.enqueue`                                         | `player`, `item` (a `media.library` id), `mode`: `play` (default), `next` or `add`, `startItem?` | `ui`                                                 | `play` replaces the queue and starts; `next` inserts after the current item; `add` appends                                                                                                                   |
| `media.shuffle`, `media.repeat`                         | `player`, `on` or `mode` (`off`, `one`, `all`)                                                   | `ui`                                                 | Change the player's queue settings                                                                                                                                                                           |

- `player` and `item` ids carry the instance prefix (ADR-020); a command naming ids of two
  instances is refused.
- A player outside the hub's allowed list, or unavailable, fails with an explicit result.
- A **Maximum volume from the hub** per player (optional, see [Configuration](#plugin-instance))
  caps `media.volume`. The cap applies only to commands from the hub, not to Music Assistant's
  own apps.
- None needs local confirmation: they are music playback on the house's own speakers.

## Configuration

### Plugin instance

Per plugin instance (stored in `instanceSettings`). The token is a credential: stored under
ADR-014, sent only in `hello`, and never logged.

Required:

- **Server URL**, for example `http://music.example.lan:8095`. The plugin connects to `/ws`.
- **Access token** (credential): a long-lived token created in Music Assistant under Settings →
  Profile.

Optional:

- **Allowed players:** which of Music Assistant's players the hub lists and controls. Default:
  all the account can see. Music Assistant's per-user player filter is the stronger control
  (see below); this list narrows further.
- **Hub player:** the hub's own DLNA renderer as Music Assistant lists it, so it is labelled
  "This hub" and offered first. Music Assistant wraps a plain DLNA renderer in a "universal
  player" and hides the DLNA entry itself, so the hub player is that universal player. Music
  Assistant gives it a random id and lists the renderer's UDN among its output protocols, so it
  is matched automatically by that UDN; chosen from the list otherwise.
- **Room player** (D4): the speaker in the hub's room, which Now playing follows when the hub is
  not playing, including into any group it joins. Default none.
- **Maximum volume from the hub**, per player. Default none.
- **Artwork cache size** (default 200 MB).

### Recommended Music Assistant setup

Documented in the setup wizard; these are changes the administrator makes in Music Assistant, not Family
Hub.

- **A dedicated Music Assistant user for the hub.** Everything that user can see can appear on a
  kitchen screen, including personal playlists shared with it. Family members keep their own
  accounts.
- **Limit the user to the hub's speakers** with Music Assistant's per-user player filter, so the
  hub cannot start music in a bedroom.
- **Give the hub user the User role.** Music Assistant 2.10.13 has three fixed roles: Admin, User
  and Guest. Guest has exactly the permissions the hub needs (read the library, read and control
  players and queues), but Guest accounts cannot have long-lived tokens. User adds library
  changes, which the plugin never makes. Never use Admin.
- **Token expiry.** Long-lived tokens do not renew on use. Music Assistant's settings describe
  them as expiring after 10 years, but the 2.10.13 server code sets one year. The plugin reads
  the expiry from the token itself rather than assuming either, and shows a standing health
  warning from 30 days before. Until then the players stay usable. A replacement token goes in the instance settings.

## Integration

### API

Music Assistant server WebSocket API at `/ws` on the web server port (8095 by default). Official
references: [API documentation](https://www.music-assistant.io/api/), the server's own
`/api-docs` pages (commands and schemas for the running version), the
[web server and authentication notes](https://github.com/music-assistant/server/blob/dev/music_assistant/controllers/webserver/README.md)
and the [models package](https://github.com/music-assistant/models).

Protocol, as checked against the 2.10.13 server source:

- On connect the server sends `server_info`, including `server_version`, `schema_version` and
  `min_supported_schema_version`. The plugin checks them before anything else.
- The client then sends `{"message_id", "command": "auth", "args": {"token"}}`. Until that
  succeeds only public commands are accepted, and no events are sent. The browser-style
  WebSocket in Node.js cannot set an `Authorization` header, so the plugin always uses the `auth`
  command.
- Commands are `{"message_id", "command", "args"}`. A result echoes `message_id` with `result`,
  or with `error_code` and `details`. Long lists arrive as several messages marked `partial` (500
  items each) followed by a final one; the plugin collects them.
- Events are `{"event", "object_id", "data"}`, filtered by the user's access.
- The server closes the connection when the token is revoked or the user disabled, and drops a
  client whose outgoing queue exceeds 512 messages. The plugin reads promptly and keeps few
  commands in flight.

**Supported versions.** Minimum Music Assistant **2.10.13**, which reports API schema version 65. The plugin reads `schema_version`
from `server_info` and reports `down` with a reason below 65; it does not compare version strings.
Newer releases are expected to work while their `min_supported_schema_version` is at most 65:
2.11 is in beta and keeps the minimum at 28. The commands below were checked against the 2.10.13
source; tests record responses from 2.10.13.

| Purpose            | Command or endpoint                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Players and queues | `players/all`, `player_queues/all`, `player_queues/get_active_queue` (for a grouped player)                                                                                                           |
| Library lists      | `music/<kind>/library_items` (`artists`, `albums`, `tracks`, `playlists`, `radios`, `podcasts`, `audiobooks`), with paging and sorting                                                                |
| Item children      | `music/albums/album_tracks`, `music/artists/artist_albums`, `music/artists/artist_tracks`, `music/playlists/playlist_tracks`, podcast episodes                                                        |
| Search and recent  | `music/search` (`search_query`, `media_types`, `limit`, `library_only`), `music/recently_played_items`                                                                                                |
| Queue contents     | `player_queues/items` (`queue_id`, `limit` up to 500, `offset`)                                                                                                                                       |
| Play an item       | `player_queues/play_media` (`queue_id`, `media` as a URI, `option`: `replace`, `next`, `add`; `start_item`)                                                                                           |
| Transport          | `player_queues/play`, `pause`, `stop`, `next`, `previous`, `play_index`, `seek`, `shuffle`, `repeat`                                                                                                  |
| Volume             | `players/cmd/volume_set`, `players/cmd/volume_mute` (group players: `players/cmd/group_volume`)                                                                                                       |
| Artwork            | HTTP `GET /imageproxy/<proxy_id>?size=<80\|160\|256\|512\|1024>&fmt=jpeg`                                                                                                                             |
| Events             | `player_added`, `player_updated`, `player_removed`, `queue_updated`, `queue_items_updated`, `queue_time_updated`, `media_item_added`, `media_item_updated`, `media_item_deleted`, `providers_updated` |

A queue's id is usually its player's id; for a player in a group the plugin uses the active
queue. `media.enqueue` mode `play` maps to Music Assistant's `replace`, because its own `play`
option inserts at the current position, which surprises people who expect the album to start.

### Mapping

- **Ids:** Music Assistant URIs (for example `library://album/12`) are the plugin's item ids;
  player ids are Music Assistant player ids.
- **Artwork:** refs are `<proxy_id>:<size>`, mapping `small`, `screen` and `full` to sizes 160,
  512 and 1024, which the image proxy accepts (with 80 and 256). The plugin fetches artwork and serves it over
  the media path; no Music Assistant URL reaches the renderer. The image proxy may answer without
  authentication; the plugin does not rely on that and sends the token in an `Authorization`
  header, which `fetch` can set.
- **Position:** `elapsed_time` with its `elapsed_time_last_updated` maps to position and measured
  time; `queue_time_updated` events update it without a full player update.
- **Volume:** 0 to 100 in both.
- **Groups:** a player of type `group` is a group, with `group_members` as its members.
  `activeGroup` is the player's `active_group`, and otherwise its `synced_to`. A group that
  contains an allowed player is published even when the group itself is not in the allowed
  list, so Now playing can show it. `player_updated` events on a member report it joining or
  leaving.
- **Favourites:** the hub user's favourites. Favourites are per user in Music Assistant; the library
  is read with its `favorite` filter, which applies the connection's user.

### Searching

Music Assistant's library finds a text only as it is written in one place: "Dancing Queen by Abba", "abba dancing
queen" and "bohemian rapsody" find nothing by themselves. So the words are looked for as they are, in the library
and in the provider's sources. If that finds nothing:

- **Up to three of the words,** of three letters or more, are looked for one by one, the longest first, in the
  library only.
- **What one of them finds counts** when its name, artists and album have all the words. Small words such as "by"
  and "the" do not matter, nor whether it is one or several, and initials are one word: "J. J. Cale" is "JJ Cale".
- **Words that are spelled much alike** count when nothing has the words themselves.

### Data flow

Music Assistant → plugin (WebSocket, artwork cache) → SDK boundary → core (validation, commands,
routing) → Music widget and Now playing. Players flow as `state.update`; browsing, search and
queues as `capability.query`; artwork through the media path. Commands flow back as
`command.invoke` from the core to the plugin, which sends the matching Music Assistant command.

Playing on the hub: the plugin sends `play_media` to the hub's DLNA player → Music Assistant
streams to the hub's DLNA renderer → the DLNA plugin plays it and feeds the hub's media session,
so the doorbell pauses it and MQTT `media.pause` reaches it like any cast.

## Privacy

- What the hub can show and play is limited by the Music Assistant account, its role and its
  player filter (see [Recommended setup](#recommended-music-assistant-setup)).
- The library, recently played and queues are visible to anyone at the screen. The hub user's
  history is the hub's own, not a family member's.
- Over MQTT, only the core's existing now-playing sensor publishes, for the hub's own media
  session. A room player's state (D4) is not published.
- Logs record command names, ids and timings, never titles, artists or the token.

## Connection probe

**Test connection** opens the WebSocket API (`<url>/ws`), checks the server's schema version
(2.10.13 or later), sends the `auth` command with the token, and closes. A refused token, a server
that is too old, an unreachable host and no answer within 10 seconds are reported separately. It
sends no other command.

## Failure behaviour

Health states are the core's `ok | degraded | down` ([design 5.4](../skyhold.md#54-protocol-and-supervision)).

| State      | Examples                                                                                            | Behaviour                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | Music Assistant unreachable or restarting; slow responses; a music source inside it failing         | Players show their last-known state with its age and their controls disabled; browsing shows cached artwork but queries fail softly with "Music Assistant unavailable"; reconnects with backoff and refreshes everything on reconnect. A connection that stays open but stops answering (a command every 30 s unanswered for 10 s) is given up and reconnected |
| `down`     | Token rejected, expired or revoked; schema too old; server reports setup required; repeated failure | Reports `down` with a reason. The Music widget shows the reason and, for an auth failure, where to replace the token. An auth failure does not retry until the token changes. Nothing else is affected                                                                                                                                                         |

- Music the hub plays over DLNA keeps playing if Music Assistant's control connection to the hub
  drops: the DLNA plugin and Music Assistant's stream are independent of this plugin.
- A command to an unavailable player, or one Music Assistant rejects, fails with a result the
  widget shows briefly; nothing is retried automatically.
- An item that cannot be played (for example a streaming source signed out) shows Music
  Assistant's reason.
- A player removed from Music Assistant disappears; if it was the room player, Now playing falls
  back to the hub's session and settings show the missing player.
- A group that is removed or ungrouped while showing in Now playing is replaced by the member's
  own state on the next update.

## Implementation notes

Checked against a fake server and in use with a real server. Command names and arguments were read
from the Music Assistant server source and the `music_assistant_models` package; recheck them
against each new minimum version.

- **Artwork refs** encode the image's `proxy_id` (base64url, `a<id>:<size>`), because proxy ids
  are opaque and may contain characters outside the media-ref alphabet. A player's current item
  uses its queue item's image, else the proxy id inside `current_media.image_url`.
- **Queues:** every transport command first asks `player_queues/get_active_queue` for the
  player, so a speaker in a group controls the group's queue.
- **Library categories** come from `music/<kind>/count`; sorting uses `order_by` values `name`,
  `timestamp_added_desc` and `last_played_desc`, to be checked against the pinned server.
- **Hub player:** the `hubPlayer` setting always decides when it is set. Without it,
  the plugin takes the one player that plays through this hub's DLNA renderer. The core tells
  `media.players` providers the hub's cast targets' device ids (`hub.devices`, SDK minor version 3), and
  Music Assistant lists the renderer's UDN among a universal player's `output_protocols`, whose own
  id is random (read from the 2.10.13 source). With no match, or more than one, no player is taken
  to be the hub. `roomPlayer` is still chosen by hand.
- **The hub's own session:** `media.*` commands without `player` act on it (a cast, video, web media
  or the hub player); with nothing playing they fail with `nothing-playing`. While the hub plays a Music
  Assistant queue, skipping moves that queue.
- **The item before:** Music Assistant's own `previous` starts an item again once it has played for some
  seconds, which is what the panel's button does. Someone who asks for the one before gets it by its
  place in the queue (`player_queues/play_index`).
- **UI:** the Now playing element and a T1 **Music** widget (browse by category, open items,
  search, play, play next and add to queue, a player bar with previous, play or pause, next,
  volume and **Playing on**), and Now playing in the dock whenever the layout does not show the
  element outside the stretch zone (design 4.3). Search uses the on-screen keyboard.
- **Now playing view:** opened from the player bar, with large artwork, seek,
  shuffle, repeat and the queue. An entry is played with `media.queue-play` and removed with
  `media.queue-remove` (both UI-only), as `player_queues/play_index` and `delete_item` with the
  entry's id. What plays or has played cannot be removed. Music Assistant ignores removing an
  item it has already buffered, without an error, so the view reads the queue again and says so.
  It is read again when the item changes and every 15 s. Not checked against a real server.

## Future work

- Sendspin as the hub's player (D6): synchronised multi-room playback and better metadata than
  DLNA. Needs either the `@sendspin/sendspin-js` client (a runtime dependency) or an in-house
  client, and a decision on how it relates to the DLNA cast target.
- Favourite or unfavourite an item from the hub, as a plugin command under ADR-011 (needs
  `library.write`).
- Grouping and ungrouping speakers from the hub.
- Voice: "play the kitchen playlist" through the same commands. Opening the app on a search by voice is built
  ([Seneschal plugin](seneschal.md#searching-music-and-books)).
- Music Assistant's announcements (`players/cmd/play_announcement`) for timer and doorbell sounds
  on a room speaker (v2, design 4.5).

## Definition of done

- [x] Decisions D1 to D6 settled; the design's command list, exposure table and media session
      section updated.
- [x] Plugin document approved; ADR-021 accepted.
- [x] `media.library` and `media.players` schemas, queries and validators in `packages/sdk`.
- [x] Connects with a long-lived token through the `auth` command, requires schema
      version 65 (Music Assistant 2.10.13) or later, and reports `down` with a reason for a
      rejected token or an unsupported server.
- [x] Health warning from 30 days before the token expires.
- [x] Sends players to the core only when what it shows changed, or again once a minute so their
      age stays true, not on every player or queue event (events for players it does not show
      included); after a reconnect it sends them at once.
- [ ] The Music widget browses every category the library has, searches, opens items, and plays,
      plays next and adds to the queue on a chosen player.
- [ ] Transport, seek, volume (with the per-player cap), shuffle, repeat and the queue work on a
      speaker and on a group.
- [ ] Playing on the hub goes through the DLNA renderer, appears in the hub's media session, and
      is paused by the doorbell (after spike S7).
- [ ] Now playing follows the configured room player when the hub is not playing, without
      holding the view or being paused by the doorbell.
- [ ] When the room player or the hub is a member of a playing group (a group player or a synced
      leader), Now playing shows the group with its members here, and play and pause act on the
      group; it follows speakers joining and leaving.
- [ ] Spike S7 records what Music Assistant does when the hub, as a group member, is paused by
      the doorbell; only the hub goes quiet, and it rejoins afterwards.
- [x] MQTT `media.*` requests with a `player` argument are refused; new commands are UI-only.
- [ ] The widget resumes its tab, position and chosen player within 24 hours.
- [ ] With Music Assistant stopped, the widget shows last-known state and recovers by itself when
      it returns.
- [ ] The token never reaches the renderer or the logs; no Music Assistant URL reaches the
      renderer.
- [ ] Tests run against a fake Music Assistant server built from recorded responses of Music
      Assistant 2.10.13, with no real tokens in fixtures.
- [ ] Checked against a real Music Assistant instance, controlling only players the tester
      names.
