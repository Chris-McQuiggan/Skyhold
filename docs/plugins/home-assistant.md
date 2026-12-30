# Home Assistant Plugin

The canonical requirements are in [the design](../skyhold.md#55-home-assistant-plugin-first-plugin);
this document adds provider-specific detail. Transport rationale: [ADR-001](../adr/ADR-001-home-assistant-websocket.md).

## Purpose

The Home Assistant plugin is the primary Skyhold integration for v1. It exposes Home Assistant
data and services through the Skyhold capability system, so widgets and automations consume
household information without depending directly on Home Assistant APIs.

## Status

Built (v1). Read data plus entity actions through `entities.call`, to-do list changes and timers on the lists of
voice satellites; see [Implementation notes](#implementation-notes).

## Implementation notes

- Runs in its own utility process under the plugin host ([ADR-012](../adr/ADR-012-plugin-hosting.md)).
  Settings come from the instance configuration; the token arrives only in `hello`.
- **Reading data.** It uses:
  - WebSocket `subscribe_entities` (through `home-assistant-js-websocket`) for presence, travel
    times and current weather;
  - WebSocket `weather/subscribe_forecast` for `weather.forecast`: hourly, and daily or, from a weather
    service without a daily one, twice daily;
  - REST `GET /api/calendars/<entity>?start=…&end=…` for `calendar.events`, refreshed every 10
    minutes and on reconnect, from 35 days before today to 62 days after by default
    (`calendarPastDays`, `calendarDays`), so the week and month views have data.
- **Forecasts, to-do items and timers** each come from a subscription to one entity, as Home Assistant has it
  loaded then. When Home Assistant restarts, or loads the integration behind the entity again, that subscription
  stays silent for ever. The plugin therefore subscribes anew whenever the entity is back. If it is refused, it
  asks again every 10 s, and logs why when that goes on.
- **The days of a forecast** are dated differently by each weather service:
  - Some start every day at midnight UTC, wherever the home is (Open-Meteo, the Met Office, Météo-France,
    IPMA). Such a day is published as a date. As an instant it would be the evening before in America.
  - The US National Weather Service has only days and nights. A day then has its daytime's weather and high,
    and the low of the night after it. In the evening, when only tonight is left, today is left out.
  - What has no temperature, or no time that can be read, is left out by itself, and so is a chance of rain
    that is none, such as -99%.
- **Today's high and low** are those of the day that the weather element calls today, in the hub's time zone.
  A service that has no more of today leaves them out.
- **Hidden entities, areas and devices** come from Home Assistant's registries, which the plugin reads when it
  starts, after a break in the connection, and a second after something in them has changed.
- Settings: `url`, `weather` (a `weather.*` entity), `calendars` (entities, optionally with a
  display name), `presence` (entities whose `on` or `home` means someone is present), `travel`
  (a name, a minutes sensor and an optional usual-time sensor), `transit` (line status sensors
  with an optional display name) and `calendarDays`.
- `transit.status` comes from line status sensors: one sensor per line, whose state is the
  operator's status wording, optionally with a description attribute. Each integration words its
  status differently, so the plugin keeps one **transit source** per integration
  ([`src/transit.ts`](../../plugins/home-assistant/src/transit.ts)): its wording map onto the
  neutral status set, the attributes that hold its description of a disruption, and optionally
  its operator's line colours. A state that joins several statuses with "+" (the London
  Underground integration's "Minor Delays + Part Suspended") shows the most severe part the map
  recognises. Wording no map recognises becomes `unknown`, and the hub's log (also on the admin
  remote's **Logs** page) gets one warning for each line and wording. The warning names the
  sensor, its whole state, the unrecognised parts as they would be keyed in the line's `states`
  setting, and what the line shows instead. Built-in sources:
  - `london_underground`: TfL's wording as the
    [London Underground](https://www.home-assistant.io/integrations/london_underground/)
    integration reports it ("Good Service", "Minor Delays", "Part Closure", "Exit Only",
    "Service Closed" outside operating hours, …), the `Description` attribute, and TfL's line
    colours. Chosen automatically for sensors named `sensor.london_underground_<line>`; it
    covers the Tube lines, the Elizabeth line and the DLR.
  - `generic`: plain English operator wording ("Good Service", "On Time", "Delayed", "Severe
    Delays", "Cancelled", "Suspended", "Part Closure", "Closed", "Diverted", …) and a
    `Description`, `description`, `message` or `reason` attribute. Used for every other sensor.
- Each `transit` entry may set:
  - `name` and `colour` (`#rrggbb`); without a colour, the source's line colour is used where it
    has one;
  - `source`, to choose a built-in source instead of detecting it from the entity id;
  - `states`, an object from the sensor's wording (any case) to a neutral status, checked before
    the source's map. This makes an integration without a built-in source usable from
    configuration alone, in any language, for example
    `{ "Störung": "severe-delays", "Planmäßig": "good" }`.

  Adding a built-in source for another integration means a new entry in `TRANSIT_SOURCES` with
  its wording, detail attributes and an entity pattern; the capability does not change.

- The Commute element may show these lines beside another provider's, such as
  [UK Transit](uk-transit.md). A line both provide shows twice unless its Commute app chooses one
  ([ADR-034](../adr/ADR-034-commute-pages-and-departures.md)).
- Weather conditions map onto Skyhold's provider-neutral set; temperatures are converted to
  °C. Calendar events keep all-day dates as dates.
- An authentication failure reports `down` with a reason and does not retry; an unreachable
  instance exits after 30 s so the host restarts it with backoff.
- To-do lists (`lists`): see [To-do lists](#to-do-lists).
- Timers on voice satellites (`timers`): see [Timer lists](#timer-lists).
- Doorbell and camera stills: see [Doorbell notifications](#doorbell-notifications).
- Entities and `entities.call`: see [Entity access policy](#entity-access-policy).
- Not built: live camera video (vx) and alarm sounds on a room speaker (v2).

## Manifest summary

| Field             | Value                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kinds             | `datasource`                                                                                                                                          |
| Provides          | `entities`, `calendar.events`, `weather.current`, `weather.forecast`, `presence`, `camera.stream`, `travel.time`, `transit.status`, `lists`, `timers` |
| Command requests  | `notify.raise` (doorbell only; limited to configured sources and urgencies)                                                                           |
| Network           | The configured Home Assistant URL                                                                                                                     |
| Runtime libraries | `home-assistant-js-websocket`                                                                                                                         |

## Features

- Real-time entity updates
- Calendar and weather data
- Commute travel times from travel-time sensors (`travel.time`)
- Line status from line status sensors (`transit.status`), with a wording map per integration
  (London Underground built in, plain English wording for others, and per-line wording in
  settings)
- To-do lists (`lists`), alongside other list providers such as Mealie
- The timer lists of voice satellites (`timers`), so that timers set by voice are on the panel
- v2: alarm and notification sounds on a room speaker (design 4.5)
- Camera entities and live streams where supported by Home Assistant and the camera source
- Presence detection
- Entity actions through the core `entities.call` command
- Doorbell notifications

## Configuration

Per plugin instance (stored in `instanceSettings`; the token is a credential and is never logged):

Required:

- Home Assistant URL
- Long-lived access token

Optional:

- Entity visibility overrides (include and exclude lists)
- Presence entities
- Camera mappings: for a given source, such as the doorbell, an ordered list of stream-capable
  camera entities from fastest-starting to highest quality (for example a camera's low- and
  high-resolution stream entities). This selects Home Assistant entities; it does not add
  source-specific integrations.
- Doorbell entities or events allowed to raise notifications, with the notification `key` to use
- To-do list entities (`todo`), each with an optional display name ([To-do lists](#to-do-lists))

## To-do lists

The `todo` setting names the `todo.*` entities to show in the Lists widget (design 8.4), each with
an optional display name. Nothing is shown by default.

- **Items** come from the WebSocket subscription `todo/item/subscribe`, which pushes the whole
  list when subscribing and on every change, so changes made on a phone appear at once. Items are
  kept in Home Assistant's order; an item without a `uid` cannot be changed and is skipped. A
  `description` is shown as the item's note.
- **Changes** are the `lists.*` commands ([ADR-023](../adr/ADR-023-list-commands.md)), routed to
  this plugin by the core and sent as the `todo.add_item`, `todo.update_item` (status
  `completed` or `needs_action`) and `todo.remove_item` actions, addressed by `uid`.
- **Features:** the entity's `supported_features` (`CREATE_TODO_ITEM` 1, `DELETE_TODO_ITEM` 2,
  `UPDATE_TODO_ITEM` 4) decide which commands it accepts; a list supporting none of them is
  published read-only. A command the entity does not support fails with `read-only`.
- `todo.shopping_list` (Home Assistant's own Shopping list integration) is published as a
  shopping list; every other entity as a to-do list.
- The access token's user must be allowed to call the `todo` actions; Home Assistant does not
  scope tokens further, as noted in [Entity access policy](#entity-access-policy).

## Timer lists

From version 2026.12, each voice satellite has a list of timers in Home Assistant, a `timer_list.*` entity. The
plugin provides these lists as the `timers` capability. The hub keeps its timers on one of them when the
administrator has them there, or leaves the choice to the hub
([ADR-049](../adr/ADR-049-one-timer-source.md)). There is nothing to set for this plugin.

- **Following a list:** each has a WebSocket subscription of its own, `timer_list/item/subscribe`, which gives its
  timers and then each change. A list is held in memory, so it begins anew when Home Assistant restarts or loads
  the satellite again. The plugin then tells the core that timers may have been lost.
- **Times** come from how long Home Assistant says that a timer has left, so its clock and the hub's may differ.
- **Which lists:** those whose `supported_features` include creating, pausing, cancelling and adding time. A list
  goes by the name of its satellite.
- **Changes** are the core's `timers.*` commands. They become the actions `timer_list.create_timer`, `pause_timer`,
  `unpause_timer`, `cancel_timer`, `add_time` and `subtract_time` on the list's entity. The name that a timer
  is started with reaches Home Assistant, such as a recipe's. Home Assistant cannot rename a timer, so a name
  given later stays on the hub.
- **Whose a list is** comes from the device registry, since a satellite and its list are entities of one device.
  A satellite that runs Linux Voice Assistant, told by its manufacturer and model, keeps its timers by itself
  through a restart of Home Assistant, so the hub does not put them back on that list.
- **Ringing:** a satellite that can be made quiet has a switch named **Timer ringing** on its device, which is on
  while it rings. Stopping a timer on the panel turns that off, and the panel goes quiet when someone stops the
  satellite. Linux Voice Assistant has the switch, and Voice PE has it in its development firmware. A Wyoming
  satellite has none: when a timer rings there and on the panel, each is stopped by itself.
- **Permissions:** the access token's user must be allowed to control these lists and that switch. It need not be an
  administrator.

## Entity access policy

Skyhold consumers request entity actions through `entities.call`; they never call Home
Assistant services directly. The core command registry routes requests and enforces channel
exposure; this plugin enforces the provider-specific policy below.

| Entity domain                          | UI request | Non-UI request (MQTT, plugin, voice) |
| -------------------------------------- | ---------- | ------------------------------------ |
| `light`, `switch`, `media_player`      | Allowed    | Allowed                              |
| `lock`, `alarm_control_panel`, `cover` | Allowed    | Pending until on-device confirmation |
| Everything else                        | Read-only  | Read-only                            |

This table is the default. Each plugin instance can override access per entity (read-only,
allowed, or allowed with on-device confirmation for non-UI requests). An override can never
remove on-device confirmation for non-UI requests to `lock`, `alarm_control_panel` or `cover`
entities.

Independently of channel, a per-entity override can require the settings PIN (design section 8)
both to perform an action from the UI and to approve a pending non-UI request. When a settings PIN
is configured, this defaults to on for actions that reduce security, such as unlocking a `lock`
or disarming an `alarm_control_panel`, so a child cannot unlock the door from the hub. The
requirement has no effect while no settings PIN is set.

**Initial configuration.** Tune `entities` for each household by inspecting its Home Assistant
instance (entity registry, devices, areas, entity categories, hidden and disabled flags): for
example, allow the kitchen's lights, fans, climate and scenes, and hide diagnostic and
configuration entities. Inspection is read-only and never calls a service.

### Implementation

- **Setting `entities`:** `include` (entity ids or domains; default `light`, `switch`,
  `media_player`, `lock`, `alarm_control_panel`, `cover`), `exclude`, `access` (per-entity
  `read`, `allowed` or `confirm`) and `pin` (entities whose every action needs the PIN).
- **Published:** each visible entity with its state, a small set of display-safe attributes, its
  area, the effective access, the actions offered for its domain, and `pinActions` (by default
  `unlock` and `open` for locks and `alarm_disarm` for alarm panels).
- **Policy:** an override to `allowed` for `lock`, `alarm_control_panel` or `cover` becomes
  `confirm`; the core applies the same floor to every non-UI request whatever is published, and
  asks for the settings PIN (when one is set) for `pinActions`, both from the UI and to approve
  a pending request ([core contracts](../../packages/core/README.md)).
- **Visibility:** the entity, device and area registries are read at connection and after each change
  (`config/entity_registry/list`, `config/device_registry/list`, `config/area_registry/list`);
  diagnostic, config, hidden and disabled entities are not published unless named in `include`.
- **Areas and groups:** an entity's area is its own, else its device's, else that of the one
  room group (a group with an area) that lists it, so a bulb whose device has no area still shows
  in its room. A group (a Home Assistant light group or a Hue room, which list theirs in the
  `entity_id` attribute) publishes its `members`.
- **Lights:** `light` says what a light supports, from `supported_color_modes`: any mode but
  `onoff` and `unknown` can be dimmed, `color_temp` has a white temperature range in kelvin, and
  `hs`, `xy`, `rgb`, `rgbw` and `rgbww` take a colour. Brightness is published in percent. The
  widget's `turn_on` data (`brightness_pct`, `color_temp_kelvin`, `hs_color`) is passed on as it
  is, as Home Assistant converts between colour modes. See the
  [light entity documentation](https://contributors.home-assistant.io/core/entities/light/) and
  [`light.turn_on`](https://www.home-assistant.io/actions/light.turn_on/).
- **Calls:** `entities.call` is checked again against what was published, `entity_id`,
  `device_id` and `area_id` are removed from its data, and it becomes the domain's action with
  the entity as target. The Lights widget (design 8.1) uses it to switch
  and adjust rooms and lights; it is also reachable from MQTT.

## Entity visibility

Access and visibility are separate. A per-instance visibility policy best-effort hides noisy
entities using metadata from the configured Home Assistant instance (for example entities in the
`diagnostic` or `config` entity category, or hidden or disabled entities), with explicit include
and exclude overrides. Filtering affects presentation only; it never grants access or bypasses the
access policy.

## Doorbell notifications

A configured Home Assistant entity or event may raise a Skyhold notification. The plugin
receives updates over the WebSocket connection and requests `notify.raise` through the SDK
command path; it does not publish to Skyhold's MQTT notification topic. The host must
explicitly grant this plugin instance permission to request `notify.raise`, and only the
configured doorbell source may use the `interrupt` urgency. The notification attaches the mapped
camera as `content: { kind: 'camera', ref: <camera entity> }`.

The MQTT notification route is a separate, independently configured option: an authenticated
Home Assistant MQTT client explicitly allowlisted for `interrupt`. When the same event is
configured on both routes, both must use the same notification `key` so the core deduplicates it
([design section 4.4](../skyhold.md#44-notifications)).

### Implementation

- **Settings:** `doorbells` lists the sources: an `event.*` entity (each new event rings) or a
  `binary_sensor.*` (off to on rings), with an optional `key` and `title`, and `cameras`, fastest
  first. `cameras` lists further camera entities to publish. The first state seen after
  connecting never rings. An event entity that was unavailable comes back with the time of its
  last event, which is not a new ring.
- **Grant:** the instance needs `notify.raise:interrupt` in its grants, the one grant the
  plugin's manifest requests; a plain `notify.raise` grant allows only `info` and `notice` (core
  contracts).
- **Ring:** the plugin requests the first camera's still from `/api/camera_proxy/<entity>` and
  `notify.raise` at the same time, and logs both timings. The interrupt carries
  `content: { kind: "camera", ref: "<instance>/<camera>" }`, `pauseMedia`, `resumeOnDismiss` and
  a 2-minute downgrade. It ends at the interrupt timeout the administrator sets (default 10
  minutes from the ring) and stays in the notification center
  ([ADR-038](../adr/ADR-038-notification-timeouts-and-center.md)), once however often one visitor
  rings, unless the administrator keeps interrupts out of it
  ([ADR-044](../adr/ADR-044-alarm-ringing-and-center-contents.md)).
- **`camera.stream`:** each camera with its availability, a still ref served through the media
  path (fresh on each request, reused for 0.8 s), and the stream type Home Assistant reports
  (`frontend_stream_type`). The interrupt overlay fetches the still about once a second and
  replaces it only once the new image decodes.
- **One camera per view:** entities that differ only in a `_fluent`, `_balanced` or `_clear`
  suffix are one camera, named without it. It has the lowest quality's id and still, and the
  highest available quality's still as `stillHigh`. A doorbell's first camera always keeps its own
  id and still, because the notification names it. Only configured entities are used.
- **Small stills:** `stillSmall` asks Home Assistant to scale the still to about 960 by 540. A
  Reolink Fluent still can be 3840 by 2160, too heavy for thumbnails on a Pi 5.
- **Failed stills:** when a fetch fails, the last still is served again only while it is younger
  than 10 s, so a frozen picture never passes as current.
- **Unanswered:** the notice keeps the first picture the interrupt showed, taken as the bell rang,
  in the renderer's memory.
- **vx:** live video (WebRTC or HLS) and the upgrade between mapped entities.

## Camera compatibility

Expose Home Assistant camera entities through `camera.stream`. Do not add source-specific camera
integrations: a camera is available for live playback when Home Assistant exposes it as a
stream-capable camera entity.

Use Home Assistant's camera APIs and the stream options each entity offers. Home Assistant may
provide HLS through its Stream integration or WebRTC through a native camera implementation or a
WebRTC provider; which is available depends on the camera and its integration. The Skyhold
player must use a playback path compatible with what Home Assistant provides rather than assuming
one protocol. Cameras that expose only still images are not live streams.

Live playback is vx; v1 shows stills. Verify the flow with Reolink cameras configured through Home Assistant's Reolink
integration. See the [camera entity documentation](https://contributors.home-assistant.io/core/entities/camera/),
[camera integration documentation](https://www.home-assistant.io/integrations/camera/) and
[Stream integration documentation](https://www.home-assistant.io/integrations/stream/).

## Live video measurements

Measured from a development machine (Electron 45.2.3) against Home Assistant 2026.11.3 and Reolink
cameras: one run per case, muted, WebRTC without a STUN server, and HLS with `hls.js` 1.6.13 in
low-latency mode (a scratch probe, not kept; the panel was not tested). These results are why v1
uses stills only. Time to the first decoded frame:

| Camera            | WebRTC, first open | WebRTC, reopened | HLS, first open | HLS, reopened |
| ----------------- | ------------------ | ---------------- | --------------- | ------------- |
| Garden Fluent     | 6.3 s              | 2.1 s            | none in 30 s    | 21.3 s        |
| Driveway Fluent   | 6.8 s              | 2.2 s            | none in 30 s    | 19.6 s        |
| Front door Fluent | 3.3 s              | 1.7 s            | 11.7 s          | 0.1 s         |
| Front door Clear  | 11.0 s             | 1.8 s            | 10.6 s          | 0.3 s         |

- HLS played 2.2 to 2.6 s behind live wherever it started. WebRTC's jitter buffer held 0.03 to
  0.25 s, which is not its whole delay.
- Chromium's own HLS player failed on both cameras tried.
- A still took 0.25 to 0.6 s through `/api/camera_proxy`.

## Doorbell camera fast path

In v1 the interrupt shows refreshed stills only. Everything here about live streams and the upgrade
is vx.

This implements the progressive loading in [design section 4.4](../skyhold.md#44-notifications)
for Home Assistant cameras.

- **Start early, in parallel.** When the doorbell event arrives, the plugin immediately requests a
  still image from the first mapped camera entity and, at the same time, prepares the live stream.
  It caches the still so the overlay's first request is served from memory. Neither step waits for
  `notify.raise` to complete or for the other step.
- **Still image.** Use Home Assistant's camera image endpoint, requesting a size close to the
  overlay's camera area so less data is transferred. Home Assistant rotates camera access tokens
  (about every five minutes), so fetch through the plugin's authenticated connection rather than
  caching image URLs. Until live video plays, the still may be refreshed about once a second.
- **Live stream.** Prefer WebRTC when Home Assistant offers it for the entity (natively or through
  a WebRTC provider such as go2rtc), because it usually starts faster and has lower latency than
  HLS. Otherwise use HLS. LL-HLS is on by default in the Stream integration, and Skyhold
  should not disable it. Ask Home Assistant which stream types each entity supports rather than
  assuming one.
- **Upgrade.** Start with the first (fastest) mapped entity. Once it is playing, switch to the next
  (higher-quality) entity in the background, and swap only when it has decoded a frame.
- **Recommended Home Assistant setup.** Document these in the setup wizard and health checklist;
  they are changes the user makes in Home Assistant, not Skyhold:
  - enable **Preload stream** on the doorbell camera entities, which keeps the stream warm and
    reduces start latency at some CPU cost;
  - provide a WebRTC provider where the camera supports one;
  - map Reolink's lower-resolution stream entity before its higher-resolution one.
- **Measure.** Record per-step timings (event received, overlay shown, first still, first live
  frame, upgrade) in the log so they can be checked against the design's doorbell targets.

## Transport and data flow

- Primary transport: the Home Assistant WebSocket API via `home-assistant-js-websocket`.
- Use subscriptions and real-time updates; poll only where no subscription mechanism exists.
- Data flow: Home Assistant → plugin instance → SDK boundary → core capability layer → widgets.

## Connection probe

**Test connection** sends one `GET <url>/api/` with the long-lived token as a bearer token, the
Home Assistant REST API's own health check, which answers "API running." when the token is
accepted. HTTP 401 means the token was refused; a certificate error, an unreachable host or no
answer within 10 seconds are reported as such. It opens no WebSocket and reads no entities.

## Failure behaviour

Health states are the core's `ok | degraded | down` ([design section 5.4](../skyhold.md#54-protocol-and-supervision)).

| State      | Examples                                            | Behaviour                                                                                          |
| ---------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `degraded` | Network interruption, one camera unavailable        | Keep reconnecting; continue serving last-known data with its age                                   |
| `degraded` | A calendar cannot be read                           | Try again after 30 s. Only the calendars count as out of date                                      |
| `down`     | Authentication failure, repeated connection failure | Report `down` with a reason; the core circuit breaker applies; nothing else in Skyhold is affected |

An authentication failure should not retry in a tight loop; it needs user action to fix the token.

## Future work

- Live video in the doorbell interrupt, and its upgrade between mapped entities (vx)
- Home Assistant Assist
- Additional capabilities
- Rich device metadata

## Definition of done

- [x] Connects to Home Assistant and reconnects automatically after either side restarts
      (library reconnection; restart of the plugin process by the host).
- [x] Sends weather, presence, travel and transit to the core only when they change, or again once
      a minute old so their age stays true, not on every entity change: a restarting Home
      Assistant reports thousands, which held the core up for seconds (check 12.6).
- [x] Notices a Home Assistant that hangs with the connection still open: it pings every 30 s,
      and reconnects when a ping is not answered within 10 s, so doorbell events are not missed
      silently.
- [x] Receives real-time state changes.
- [x] Provides weather, calendar and presence data through their capabilities (checked against
      a real instance).
- [x] Shows each day of a forecast on its own date, with its low, from every kind of weather service, with tests
      (tried with six real ones).
- [x] Goes on showing changes to to-do lists, forecasts, areas and hidden entities after Home Assistant restarted or
      loaded what is behind them again, with tests (tried with a real Home Assistant).
- [x] Keeps the timers of a voice satellite's list and the panel the same, through a restart of Home Assistant and
      of the satellite, with tests (tried with a real Home Assistant and a stand-in satellite).
- [ ] Stops a real satellite ringing from the panel, and the other way round.
- [ ] Provides Home Assistant cameras as refreshed stills; verified with Reolink cameras through the Home Assistant Reolink integration.
- [ ] Enforces the entity access policy, including on-device confirmation for protected domains.
- [ ] Raises the doorbell interrupt under its grant, deduplicated with the MQTT route by `key`.
- [ ] Doorbell camera shows its first still early and refreshes it, with step timings logged.
- [x] Reports health correctly and fails without affecting the rest of Skyhold.
- [ ] Powers the weather, calendar and doorbell experiences.
