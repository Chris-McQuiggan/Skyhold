# ADR-030: Hub Audio Player

## Status

Accepted

Date: 2026-11-25

## Context

Library providers with no multi-room audio service in between (Jellyfin music and audiobooks,
Audiobookshelf books) need the hub itself to play from a library it browses: playback that carries
on when a widget closes, a queue, resume points synced back to the provider, and a place in the
hub's media session so the one-audible-source rule, the doorbell and Now playing apply
([ADR-022](ADR-022-one-audible-source-and-web-media-bridge.md)). A widget cannot own playback (it
is replaced, minimised or closed), the core owns state, only the renderer decodes audio, and
streams reach it only through the media path ([ADR-019](ADR-019-plugin-media-path.md)).

## Decision

### The hub player

- The core keeps one queue the hub plays itself
  ([`hub-player.ts`](../../packages/core/src/services/hub-player.ts)), published at
  `media.hubPlayer`: items (instance-prefixed ids, title, artists, album or book, artwork, duration,
  chapters, `owner`), index, state (`playing`, `paused`, `idle`, `loading`, `error`), position with
  its time, muted, shuffle and repeat. Its loudness is the hub's Media volume times the item's
  instance's level adjustment ([ADR-036](ADR-036-sound-categories.md)). It is a source of the hub's media session, not a
  `media.players` entry ([ADR-021](ADR-021-media-players-and-commands.md)).
- Queue, index and position persist ([ADR-009](ADR-009-local-persistence.md)); stream refs do not.
  After a restart it is paused where it was and never starts by itself. Items may come from
  several instances.

### Playback in the renderer

- One `<audio>` element in the application root, outside every widget
  ([`HubAudio.vue`](../../apps/ui/src/widgets/hub/HubAudio.vue)); widgets reach the player only
  through state and commands.
- For the current item the core asks its provider for a stream: `media.playback` (`media.library`)
  or `spoken.play` (`spoken.library`), returning a media ref, how it seeks (range or restart),
  duration and, for a book's tracks, `src.offsetSec` so a multi-file book plays as one item in book
  time. The next music item's stream is fetched in the last 30 s of the current one (not a spoken
  item's, which would open a listening session). Gapless playback is not a goal.
- Seeking a ranged stream is the element's; seeking an unbounded stream asks for a new ref at the
  new position.
- The renderer reports element events with the UI-only `media.report` (`loaded`, `playing`,
  `paused`, `ended`, `error`, position) at each change and every 5 s while playing; the core
  advances on `ended`. A reloaded renderer resumes from the last position, paused.
- `media.tracks` expands an album, playlist, artist or book into its playable items, so widgets
  never build queues.

### Commands

No exposure change. The hub player is the reserved player id `hub`. `media.enqueue` (optional
`startSec`), `next`, `previous`, `shuffle`, `repeat` and `rate` act on it with `player: "hub"`, UI
only. `media.play`, `pause`, `stop` and `seek` without `player` act on the hub's session, so MQTT
can pause the hub player like a cast; a non-UI request with `player` is refused (ADR-021).
`media.volume` with `player: "hub"` sets only its mute; its level is the Media volume, set with
`audio.volume` ([ADR-036](ADR-036-sound-categories.md)).
A widget browsing a library with no `media.players` offers "This hub".

### Session and progress

- The hub player follows ADR-022 (newest audible wins; the doorbell pauses and resumes it) and
  shows in Now playing.
- The core sends the item's provider `media.progress` (or `spoken.progress`, every 15 s) when an
  item starts, pauses, stops or ends, on seeks, and every 30 s while playing, if the provider
  asked for it in `hello` (`progress`). Not retried; no grant needed. Replacing the queue sends
  `stopped` for the replaced item first.

### Spoken word

- **Spoken items:** from `spoken.library`, or `media.library` items of kind `audiobook`, `podcast`
  or `episode`. Anything else, or unknown, is music.
- **Speed:** 0.75×–2× in 0.05 steps, per item, persisted, pitch preserved, set with UI-only
  `media.rate`; a provider may give a default. Music always plays at 1×.
- **Chapters:** next and previous move by chapter, then by item; previous within 3 s of a chapter
  start goes to the chapter before.
- **Skip buttons** replace previous/next for spoken items on every surface, as `media.seek` by
  `skipBackSec` (default 10) and `skipForwardSec` (default 30), set under **Settings › Media**.
  Disabled, not replaced, when the source cannot seek.
- **Picking up the thread:** after a pause of more than 60 s, resume 5 s earlier.
- **The most recent listening wins:** before a `spoken.library` item plays on after a pause or
  restart, the hub asks the provider (`spoken.resume`) and starts where it was last heard, silent
  until it knows, falling back to its own place after 5 s. Interrupts under 10 minutes skip the
  check. Items carry `syncedSec` and `heardAt`, persisted.
- **Taps while paused** (skips, chapter moves, the seek bar, Play) check the provider first; if the
  place moved by more than 5 s, the hub moves there, drops the tap and says so. A place is trusted
  for 15 s after a check; no answer within 2 s (5 for Play) lets the action through and backs off
  that provider for 30 s. Exact chapter picks, **Play from the start**, speed, MQTT and anything
  while playing are not checked. The Listen widget refreshes a paused item's place with UI-only
  `media.catch-up`.

### Failure

A stream that fails is retried once, then marked unplayable and skipped, stopping after three in a
row. A provider that is down pauses the player with the reason, without moving on.

## Consequences

### Benefits

- Music and books play from any library provider with no multi-room service and no per-provider
  code in the core or renderer.
- Playback survives widgets closing and restarts (as a paused queue).
- Audiobooks get the controls listeners expect on every surface.

### Costs

- A queue service, extra queries and notifications, and UI-only reporting commands.
- A long-lived renderer element outside the widget system that layout changes must not tear down.
- Position is known only to within 5 s after a renderer crash.

## Alternatives Considered

### The Music widget plays the audio

Music would stop when the widget closes, and two widgets could each hold a queue.

### Library music only through a service like Music Assistant

Still an option for households that run one; households without one would get no library music.

### A DLNA push from the core to its own renderer

Makes the core speak UPnP to itself, and casts lose the queue and progress providers need.

### Playback in the main process or a hidden window

A second decoding surface and audio routing; the renderer already has the element, media path and
CSP.

### Skip lengths per instance, or skip buttons for music

Different buttons for the same action would surprise people; music listeners move by track.
