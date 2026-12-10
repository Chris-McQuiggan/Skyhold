# ADR-021: Media Players Capability and Player Commands

## Status

Accepted

Date: 2026-11-23

## Context

The core keeps one media session for what the hub itself plays, fed by a widget or a cast source
(design 4.6), and the `media.play|pause|seek|volume|stop` commands act on it. The
[Music Assistant plugin](../plugins/music-assistant.md) adds speakers elsewhere in the house
(Sonos, Google Cast, AirPlay, groups) that the hub should browse for and control. That needs:

- a provider-neutral way to list those speakers and their state, because widgets bind to
  capabilities, never to a plugin (design 5.3);
- commands to control them, because every action is a command in the registry (ADR-004), and
  each channel's reach must be explicit (design 4.1).

This ADR records the [Music Assistant plugin](../plugins/music-assistant.md)'s decisions D1 and D2
as a contract.

## Decision

### Capability `media.players`

A new capability, separate from `media.library`, so a provider can offer one without the other.
Published state lists each player the hub may control: id, name, kind (speaker, group, the hub),
availability, playback state (`playing`, `paused`, `idle`), current item (title, artists, album,
artwork ref), duration, position with the time it was measured, volume (0 to 100), muted,
shuffle, repeat (`off`, `one`, `all`), group members, and `activeGroup`: the player it is
currently playing as part of (a group it belongs to, or a speaker it is synced to). A player's
**effective player** is its `activeGroup` when set, otherwise itself. One player may be marked
as the hub (the hub's own renderer as the provider sees it). A `media.queue` query (ADR-020) pages
through a player's queue. Artwork uses the media path (ADR-019). The schema lives in
`packages/sdk` with the `media.library` schema.

A player is not the hub's media session. The hub's own playback stays in the core session, fed by
the DLNA cast target even when a `media.players` provider started it.

### Commands

- `media.play`, `media.pause`, `media.stop` and `media.seek` take an optional `player` argument
  (an instance-prefixed `media.players` id). Without it they act on the hub's session. With it
  the core routes them to that player's provider.
- `media.volume` always names a `player` and is UI-only: the hub's own Media volume is
  `audio.volume` ([ADR-036](ADR-036-sound-categories.md)).
- New core commands: `media.next` and `media.previous` (`player?`); `media.enqueue` (`player`,
  `item` as a `media.library` id, `mode`: `play`, `next` or `add`, optional `startItem`);
  `media.shuffle` and `media.repeat` (`player`, and the setting).
- **Exposure (D3).** The new commands and `media.volume` are `ui` only. `media.play`, `pause`, `stop` and `seek` keep
  `ui` and `mqtt`,
  but a non-UI request with a `player` argument is refused: exposure depends on the arguments.
  Home Assistant controls these speakers through its own integrations, so MQTT reach adds
  nothing.
- None requires local confirmation. A provider may cap volume per player for commands from the
  hub.
- The core forwards a routed command to the provider instance over the SDK as a host-to-plugin
  request, validated at the core edge and with a timeout, as for plugin commands (ADR-011). The
  provider needs no `commandRequests` grant, because it receives commands rather than issuing
  them.

### Now playing (D4)

Now playing in the ambient view and the dock shows the first of:

1. the hub player's effective player, when playing or paused, so that when the hub is a member
   of a speaker group, the group is shown rather than just the hub's own stream;
2. any other playback in the hub's media session;
3. the effective player of one configured room player, when playing or paused.

Play and pause there act on the effective player, so on a whole group. A `media.players` entry
shown this way does not hold the view, and the doorbell pauses only the hub's own session,
never a group or the room player. Speakers joining a group or leaving it are followed as the
provider reports them.

Whatever is paused leaves Now playing after two hours, or when someone clears it there with the
`ui`-only `media.clear`, so a paused book is not what it falls back to for ever. Clearing ends the
session: the hub player's item, cleared either way, sends its
place to its provider (a book's Audiobookshelf session closes) and the hub forgets the queue; the
provider keeps the place, so the item's own widget plays on from it. Clearing a cast or web app by
hand stops it. Something else that pauses takes the cleared one's place. Native video is not affected
([`now-playing-clear.ts`](../../packages/core/src/services/now-playing-clear.ts)).

Media commands that name no player (MQTT, so Home Assistant) reach a paused hub player, cast or
web app only for **Remote resume** minutes after it paused:
default 60, 15 to 120, set on the admin remote (`settings.core` `remoteResumeMin`). After that,
or once it is cleared, they report `nothing-playing`, so an old pause does not take a Play meant
for something else. The panel's Now playing and the source's own app name the player and still
resume it; at least 15 minutes leaves the doorbell call card's resume working.

## Consequences

### Benefits

- The Music widget works with any provider of the two capabilities, so Music Assistant can be
  replaced without UI changes.
- Remote reach is unchanged: MQTT can still control only the hub's own playback.
- Doorbell and presence behaviour stay tied to the hub's own session, which the hub controls
  fully.

### Costs

- The core gains player routing and five commands; the exposure check must inspect arguments.
- Two kinds of "now playing" (the hub's session and a room player) must be presented without
  confusing people.

## Alternatives Considered

### Player state inside `media.library`

Rejected. Library and playback are separable: a provider may only browse (Jellyfin feeding the
hub) or only play (a speaker system without a library).

### Plugin-registered commands (ADR-011)

`plugin.music-assistant.play` and similar would work without core changes, but the Music widget
would then bind to a plugin, contradicting design 5.3.

### MQTT control of speakers

Rejected for v1 (D3). Home Assistant already controls Music Assistant directly.

### Room player as the hub's media session

Rejected. The doorbell would then pause music in another room, and a speaker playing elsewhere
would keep the hub from returning to the ambient view.
