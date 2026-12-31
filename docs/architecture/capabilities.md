# Capabilities

The canonical requirements for this document are in [../skyhold.md](../skyhold.md#53-capabilities),
whose plugin and capability decisions take precedence. This catalog names the capabilities and
their purpose; it does not define wire formats.

## Purpose

Capabilities are the abstraction layer between plugins and consumers. Widgets and core services
consume a capability rather than a specific plugin, so providers can be replaced without changing
consumers.

```text
Weather widget -> weather.current -> Home Assistant provider
                                  or another weather provider
```

The widget does not know or care which provider supplies the data.

## Principles

- Consumers depend on capabilities, not plugins.
- Several plugin instances may provide the same capability. The core owns provider selection and
  health state; a configured widget's source mapping says which instances it uses
  ([ADR-029](../adr/ADR-029-configured-widgets-and-source-mapping.md)).
- Providers may appear or disappear at runtime; consumers must handle "no provider".
- Capability schemas live in `packages/sdk`, are versioned and must stay JSON-serializable.
- A degraded provider continues serving last-known data with its age.
- Writes and actions go through core commands (for example `entities.call`), never directly from a
  consumer to a provider API.
- Provider data is untrusted ([ADR-041](../adr/ADR-041-plugin-data-is-untrusted.md)). Each
  capability's state and query results have a spec next to their schema, the only validator of
  that data: it bounds every list and number, and the core keeps only the fields it names and
  checks or normalises each string by its own format. Data refused as a whole leaves the last good
  data, stale, and the instance `degraded` until valid data arrives. Ids,
  cursors and media refs, each kind of date and time, colours, languages and time zones each have a
  format with its own check, and are never altered: an optional value that fails is dropped, a
  required one refuses the update; an enum field
  accepts only its own values. Names and titles are `text` (one line), descriptions and details
  `lines`, and recipe steps, notes and descriptions `markdown` (paragraphs, emphasis and lists).
  No field is HTML: a provider converts HTML it receives with a parser. See
  [the core's contract](../../packages/core/README.md#untrusted-plugin-data).

## What is not a capability

- **Commands** are actions in the core registry ([ADR-004](../adr/ADR-004-command-based-interaction-model.md)).
  Plugins request them through the SDK under an explicit host grant.
- **SDK operations** are plugin-to-core protocol messages. `timers.suggest` is an SDK operation:
  a plugin (for example Mealie) offers a timer; the user's action invokes the `timer.start` command.
- **Casting** is a plugin kind (`cast-target`) that feeds the core media session; it does not
  provide a capability for widgets.

## Initial capabilities

| Capability           | Provides                                                      | Example providers                        | Example consumers                         |
| -------------------- | ------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------- |
| `calendar.events`    | Calendar events                                               | Home Assistant                           | Calendar widget                           |
| `weather.current`    | Current weather conditions                                    | Home Assistant                           | Weather widget                            |
| `weather.forecast`   | Weather forecasts                                             | Home Assistant                           | Weather widget                            |
| `photos`             | Images and albums                                             | Immich                                   | Photos widget                             |
| `recipes`            | Recipes and meal plans                                        | Mealie                                   | Recipe widget                             |
| `media.library`      | Media browsing and playback sources                           | Music Assistant, Jellyfin (experimental) | Music widget                              |
| `video.library`      | Films, series, episodes and recordings, with streams          | Jellyfin (experimental)                  | Watch widget                              |
| `tv.live`            | Live TV channels, the programme guide and recordings          | Jellyfin (experimental)                  | Watch widget                              |
| `spoken.library`     | Audiobooks and podcasts, with chapters and listening progress | Audiobookshelf                           | Listen widget                             |
| `media.players`      | Speakers a provider plays on, their state and queues          | Music Assistant                          | Music widget, Now playing                 |
| `camera.stream`      | Camera stills, and stream variants for live video (vx)        | Home Assistant                           | Interrupt overlay, Cameras widget         |
| `entities`           | State of household entities; actions via `entities.call`      | Home Assistant                           | Lights widget, discovery                  |
| `presence`           | Occupancy information                                         | Home Assistant                           | Core display power                        |
| `travel.time`        | Travel time to named destinations, with typical time          | Home Assistant                           | Commute element of ambient view           |
| `transit.status`     | Status of public transport lines, in a neutral set            | Home Assistant, UK Transit               | Commute element                           |
| `transit.departures` | Live departures by board                                      | UK Transit                               | Commute element                           |
| `lists`              | Shopping and to-do lists and their items                      | Mealie, Home Assistant                   | Lists widget, ambient view                |
| `timers`             | Timer lists, such as those of voice satellites                | Home Assistant                           | Core timers                               |
| `reminders`          | Alarms and reminders: what is due and what is coming          | Seneschal                                | Notices, Reminders widget                 |
| `display.control`    | Monitor power, brightness and volume state                    | Dell C5522QT (vx)                        | Core display power                        |
| `assistant.presence` | Who answers by voice, and whether they listen, think or speak | Seneschal                                | Assistant element, how loud the hub plays |

### Notes

- **`photos`:** sources (albums, folders, people, tags, favourites, memories), assets with image
  references by size, and full detail (place, people, tags, albums, camera). Defined in
  [`packages/sdk/src/photos.ts`](../../packages/sdk/src/photos.ts). Browsing, search, detail and
  slideshow decks are on-demand queries ([ADR-020](../adr/ADR-020-capability-queries.md));
  images and video load through the media path ([ADR-019](../adr/ADR-019-plugin-media-path.md)),
  never from provider URLs. The slideshow's order and position belong to the core.
- **`media.library`** and **`media.players`:** browsing, search and queues are on-demand queries
  (ADR-020); artwork loads through the media path (ADR-019). Players are speakers the provider
  controls, not the hub's own media session; the `media.*` commands act on one when given a
  `player` argument ([ADR-021](../adr/ADR-021-media-players-and-commands.md)). A player's optional
  `controls` (`next`, `previous`, `seek`) say what its current source accepts; an absent field is
  unknown and the UI offers the control. Its optional `ownSource` says it is playing the provider's
  own queue; absent means not known to be. `media.previous` with `before: true` asks for the item before
  the present one, never for the present one from its start. A provider that marks the
  hub's player (`hub`) and sets it gets its app opened from Now playing when it streams to the hub,
  whichever plugin it is. Provider detail is
  in [the Music Assistant plugin](../plugins/music-assistant.md#capabilities).
- **`video.library`** and **`tv.live`:** defined in
  [`packages/sdk/src/video.ts`](../../packages/sdk/src/video.ts). Browsing, search, the guide and
  streams are on-demand queries (ADR-020); images, streams and WebVTT text tracks load through the
  media path (ADR-019). Playback is the
  hub's own media session, not a provider player. Recording is a provider's plugin command, not
  part of the capability. Provider detail is in
  [the Jellyfin plugin](../plugins/jellyfin.md#capabilities).
- **`spoken.library`:** kept apart from music-shaped `media.library` because items carry
  listening progress, chapters, narrators and series. Defined in
  [`packages/sdk/src/spoken.ts`](../../packages/sdk/src/spoken.ts). Browsing and sessions are on-demand queries
  (ADR-020); covers and audio load through the media path (ADR-019); items play on the hub player
  ([ADR-030](../adr/ADR-030-hub-audio-player.md)). Provider detail is in
  [the Audiobookshelf plugin](../plugins/audiobookshelf.md#capabilities).
- **`lists`:** lists with ids, a kind (`shopping` or `todo`), a read-only flag, optional groups
  with an order, and items with text, checked state, position, group and sources. Defined in
  [`packages/sdk/src/lists.ts`](../../packages/sdk/src/lists.ts). Unlike other capabilities,
  consumers see every provider at once (`plugins.merged.lists`; an `all` mapping under ADR-029). Changes are the `lists.*`
  commands, routed to the list's provider ([ADR-023](../adr/ADR-023-list-commands.md)).
- **`camera.stream`:** defined in [`packages/sdk/src/camera.ts`](../../packages/sdk/src/camera.ts)
  (version 1: stills and the stream types offered; live playback is vx). A source may be used for live playback only when the provider exposes it as
  a stream-capable camera. Still-image cameras are not streams. To support progressive loading
  ([design section 4.4](../skyhold.md#44-notifications)), the contract covers a fast still
  image and an ordered list of stream variants, from fastest-starting to highest quality, so a
  consumer can show a still first and then upgrade. A camera may also offer `stillSmall`, the still
  scaled down, and `stillHigh`, a better still of the same view. Entities that show one view in several qualities are one camera.
- **`entities`:** defined in [`packages/sdk/src/entities.ts`](../../packages/sdk/src/entities.ts),
  with each entity's access (`read`, `allowed`, `confirm`), actions and PIN-protected actions,
  its area, and a group's `members` (ids, prefixed like the entity's). A light's optional `light`
  says what it supports (brightness, white temperature, colour) and how it is set; a provider that
  publishes it accepts `LightTurnOnData` with `turn_on`.
  Entity actions go through the core `entities.call` command and the selected
  provider, and must respect that provider's access and confirmation policy.
- **`presence`:** consumed by the core for display dim, sleep and wake ([design section 4.7](../skyhold.md#47-presence-and-display-power)).
- **`travel.time`:** a destination name, current travel time, the usual travel time where the
  provider knows it, and the time of the last update. Home Assistant provides it from travel-time
  sensors (for example the Waze or Google Maps travel time integrations).
- **`recipes`:** recipes with ingredients (parsed quantity where known, for scaling) and steps
  (the ingredients each uses, an optional duration), organisers for browsing, and meal plans.
  Search, recipe detail and plans are on-demand queries (ADR-020); images load through the media
  path (ADR-019). The open recipe, step and scale belong to the core, in the Recipe widget's
  snapshot; step durations become `timers.suggest` offers. Provider detail is in
  [the Mealie plugin](../plugins/mealie.md#capabilities).
- **`transit.departures`:** boards of live departures, each already limited to the platforms its
  provider was set up with. Defined in
  [`packages/sdk/src/capability-data.ts`](../../packages/sdk/src/capability-data.ts). It,
  `transit.status` and `travel.time` are merged capabilities
  ([ADR-034](../adr/ADR-034-commute-pages-and-departures.md#capabilities)).
- **`transit.status`:** lines with a display name, an optional line colour (`#rrggbb`), a
  provider-neutral status (`good`, `minor-delays`, `severe-delays`, `reduced-service`,
  `part-suspended`, `suspended`, `part-closure`, `closed`, `special-service`, `information`,
  `unknown`, and `service-closed` for a line's normal closure outside its operating hours, which
  is not a disruption) and the provider's own description of a disruption. Defined in
  [`packages/sdk/src/capability-data.ts`](../../packages/sdk/src/capability-data.ts). Home
  Assistant provides it from line status sensors, with a wording map per integration and
  per-line wording in settings ([Home Assistant plugin](../plugins/home-assistant.md)); the
  [UK Transit plugin](../plugins/uk-transit.md) provides it too. A provider may give `attribution`, which
  its terms require, and a line's `scope` says that a route's status is its operator's. The Commute
  element shows it as one of its pages (ADR-034).
- **`lists`:** several providers may each supply several lists. Nothing assumes Mealie is the only
  shopping list. Items change through the `lists.add`, `lists.check`, `lists.uncheck` and
  `lists.remove` core commands, routed by list id ([ADR-023](../adr/ADR-023-list-commands.md)).
- **`timers`:** lists of timers that a provider keeps, each with its timers, whether it can be reached,
  whether it may have begun anew, the voice satellite that it belongs to and whether that rings. Defined in
  [`packages/sdk/src/timers.ts`](../../packages/sdk/src/timers.ts). Only the core reads it: it keeps the hub's
  timers on one of the lists, or on none ([ADR-049](../adr/ADR-049-one-timer-source.md)), and changes that one
  through the `timers.*` provider commands. Widgets show the core's timers.
- **`reminders`:** the reminders that are due here, those that somebody answered, and the alarms, reminders and requests
  for later that are coming, each with what it says, its time and days, its rooms and whom it is for or who does it; the rooms and people to choose
  from; and whether they may be changed here. Defined in
  [`packages/sdk/src/reminders.ts`](../../packages/sdk/src/reminders.ts). A provider that keeps none for this hub
  withdraws the capability. Changes are the `reminders.*` commands, routed to the provider ([ADR-051](../adr/ADR-051-alarms-and-reminders-from-the-assistant.md)).
- **`display.control`:** reports what the attached monitor supports and its current state. The
  core routes the `display.*` commands to the selected provider, falling back to the platform
  adapter and then software dimming ([design section 4.7](../skyhold.md#47-presence-and-display-power)).

- **`assistant.presence`:** what a voice assistant does now, where the panel is
  ([ADR-047](../adr/ADR-047-voice-through-a-plugin.md)): a state (`idle`, `listening`, `thinking`,
  `speaking`), and who answers, by name, with an optional colour, the picture for what they do now and those
  that may follow. It also says which voice satellite is the panel's own, or that there is none. Defined in
  [`packages/sdk/src/assistant.ts`](../../packages/sdk/src/assistant.ts). Pictures load through the media path
  (ADR-019). What was heard and what is said are not in it: a voice assistant's plugin gives those to the hub
  apart, which shows them for a moment and keeps none of them.

## Future capabilities

Candidates only; not part of v1: `ai.assistant`, `location`, `annotation`, `energy`,
`map.tiles` (background map tiles for a photo map, vx).
