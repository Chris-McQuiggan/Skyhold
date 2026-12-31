# @skyhold/core

The headless core (design 3): state tree, command registry, event bus, layout and widget
service, display control chain, health model and persistence. It imports nothing from Electron
or Vue; [`test/architecture.test.ts`](test/architecture.test.ts) enforces that.

This file documents the contracts the core owns. The canonical requirements are in
[the design](../../docs/skyhold.md).

## Using it

```ts
import { createCore } from "@skyhold/core";
import { SqliteDocumentStore } from "@skyhold/core/store/sqlite";

const { store } = SqliteDocumentStore.open("/path/to/skyhold.db");
const core = createCore({ instanceId: "kitchen", store, platform });
core.start();
core.connect(port, "ui"); // serve a bridge client; the host fixes the channel
```

`core.stop()` stops at once. `await core.shutdown(limitMs)` is for the process ending: what the
hub player is playing sends its place first, and the plugins are given their grace to finish (an
open Audiobookshelf session is closed with its place), within `limitMs` in all. The shell awaits it
when it quits.

`@skyhold/core/store/sqlite` is a separate entry point so that the rest of the core (and the
in-page development harness in the renderer) never loads the native module.

## State paths

Roots are fixed by design 4.1. Paths are dot-separated; subscribers to a path are notified when
it, an ancestor or a descendant changes. Values are JSON and deep-frozen.

[`StatePaths`](src/state-paths.ts) gives the type at each path below, and `StateTree.get` and
`set` check against it: a read and its owner's write agree, and a path that may be absent says
so. A path it does not list reads as `unknown`. Add a path there when adding it here.

| Path                                                                       | Owner                           | Shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `layout.templates`                                                         | `WidgetService`                 | Saved layouts (`LayoutTemplate`), keyed by id: `ambient`, `working`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `layout.current`                                                           | `WidgetService`                 | The applied layout (`CurrentLayout`); slots hold widget instance ids                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `layout.resolved`                                                          | `WidgetService`                 | Band geometry in canvas px (`ResolvedLayout`)                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `layout.targets`                                                           | `WidgetService`                 | Tap-to-target destinations (`Target[]`)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `layout.zones`                                                             | `WidgetService`                 | Reach zone spans in canvas px (`ZoneSpans`): custom (`settings.core.reachZones`) or from the mounting height                                                                                                                                                                                                                                                                                                                                                                           |
| `layout.editing`                                                           | `WidgetService`                 | `{ startedAt, expiresAt, canUndo }` in edit mode, else `null`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `layout.dockPx`                                                            | `WidgetService`                 | Dock height in canvas px                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `layout.mounting`                                                          | `WidgetService`                 | The `Mounting` in effect (recorded, else assumed for the canvas's shape), for labelling zone boundaries with their height above the floor                                                                                                                                                                                                                                                                                                                                              |
| `layout.canvas`                                                            | `WidgetService`                 | `{ widthPx, heightPx }`: the logical canvas, short edge 1080 px, long edge from the window's shape (design 7.1); `layout.resolved` carries the same `canvasWidthPx` and `canvasHeightPx`                                                                                                                                                                                                                                                                                               |
| `widgets.types`                                                            | `WidgetService`                 | Widget catalog (`WidgetType`) keyed by type                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `widgets.instances`                                                        | `WidgetService`                 | Open and kept widget instances (`WidgetInstance`) keyed by id                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `widgets.sources.<widgetId>`                                               | `WidgetService`                 | For each app instance: capability to the instance ids its configured widget's mapping resolves to now (ADR-029); capabilities on the core default are absent, and `[]` means every listed instance is down. Widgets read `plugins.byInstance` for a mapped capability                                                                                                                                                                                                                  |
| `widgets.items.<widgetId>`                                                 | `WidgetService`                 | For each glance-only element whose app chooses items (ADR-034): capability to `{ instance, id }` in order. A capability left out shows everything                                                                                                                                                                                                                                                                                                                                      |
| `widgets.results`                                                          | `ResultsService`                | By widget id: what an open app lists to choose from now, as `{ id, name }` in its order (see Choosing from the screen). Never saved                                                                                                                                                                                                                                                                                                                                                    |
| `widgets.available`                                                        | `WidgetService`                 | Configured widget ids that are set up (ADR-029): a launchable type with every required capability resolving to an instance that exists (on the default, an unrestricted instance declaring or providing it). Hidden ones are included; the dock and Apps leave them out and show only available ones unless `showUnavailableApps` is on                                                                                                                                                |
| `display`                                                                  | `DisplayService`                | `{ power, brightness, path, softwareDim, wipe }`; `wipe` is `{ startedAt, until }` in wipe mode, else `null`                                                                                                                                                                                                                                                                                                                                                                           |
| `settings.sounds`                                                          | `SoundsService`                 | `{ files }`: MP3 files in the user sounds folder, listed by the shell (design 4.5)                                                                                                                                                                                                                                                                                                                                                                                                     |
| `settings.loudness`                                                        | `LoudnessService`               | `{ media, alarms, notifications }`: how loud each plays now, as a gain from 0 to 1 (see Audio output)                                                                                                                                                                                                                                                                                                                                                                                  |
| `settings.pin`                                                             | `PinService`                    | `{ set, unlockedUntil, retryAt }`: whether a settings PIN is set, until when protected commands run, the next allowed try                                                                                                                                                                                                                                                                                                                                                              |
| `settings.core`                                                            | `SettingsService`               | Locale, time zone (default: the host's zone, or `Europe/London` when the host has none, reports UTC or an unknown zone), theme, special themes for a range of days and every year (admin only; [special-themes.ts](src/services/special-themes.ts): `activeSpecialTheme` says which shows on a day), contrast, motion, pinned apps, calendar and month title options, reach zones, media sound processing (`audioProcessing`, [audio-processing.ts](src/services/audio-processing.ts)) |
| `settings.widgets`                                                         | `ConfiguredWidgets`             | Every configured widget (`ConfiguredWidget`) by id: each launchable type's default one (id = type), then added ones, with name, icon, `sources`, `hidden`, `isDefault` and a plugin `origin` (ADR-029)                                                                                                                                                                                                                                                                                 |
| `settings.credentials`                                                     | `HostStatusService` (shell)     | `{ mode, provider }`: credential storage (ADR-014), `encrypted` (`systemd` or `keyring`), `plaintext`, `unacknowledged` or `unavailable`; never names or values                                                                                                                                                                                                                                                                                                                        |
| `settings.wifi`                                                            | `WifiService` (shell)           | The guest Wi-Fi network (design 7.4): `{ ssid, security, hidden }` with `security` `wpa` or `open`, or null while none is set or its password is missing. Never the password                                                                                                                                                                                                                                                                                                           |
| `settings.adminRemote`                                                     | `HostStatusService` (shell)     | `{ state, reason, urls, fingerprint }`: the admin remote for the read-only page under Settings › System › Advanced (ADR-031)                                                                                                                                                                                                                                                                                                                                                           |
| `settings.updates`                                                         | `SystemService` (shell updater) | Installed and available versions, notes, size, whether the update is skipped, downloaded and installable, what is under way (`phase`, `receivedBytes`), rollback and the last outcome (ADR-026, ADR-045)                                                                                                                                                                                                                                                                               |
| `health.items`, `health.overall`                                           | `HealthModel`                   | Per-item status and the worst status; `messages` (keys with params, shown through the locale files, ADR-043) for people and `reason` in English from the shipped en-GB file; `visibility: "admin"` items appear in admin health views but not on the panel; only an `ok` item can be admin-only, so a degraded or down plugin always shows                                                                                                                                             |
| `notifications.active`, `notifications.presented`, `notifications.history` | `NotificationService`           | Active notifications; what the UI shows now (toasts, notices, alarm, interrupt, queue counts); the notification center's ended notifications with the unseen count (ADR-038)                                                                                                                                                                                                                                                                                                           |
| `notifications.ringing`                                                    | `AlarmRinger`                   | What alarm sounds now, `{ category }`, or `null` (ADR-044, see Notifications)                                                                                                                                                                                                                                                                                                                                                                                                          |
| `notifications.chime`                                                      | `InterruptChime`                | The chime of an interrupt or a reminder while it sounds, `{ seq }`, else `null` (see Notifications)                                                                                                                                                                                                                                                                                                                                                                                    |
| `timers.alarms`                                                            | `RemindersService`              | The ids of the timers that are the voice assistant's alarms, which the UI offers to snooze (see Alarms and reminders)                                                                                                                                                                                                                                                                                                                                                                  |
| `layout.resume`                                                            | `WidgetService`                 | `{ templateId, until }` while the Resume chip is offered, else `null`                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `presence.idle`                                                            | `IdleService`                   | Last touch and presence, why the view is held, dimmed and asleep flags                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `presence.occupied`                                                        | `CapabilityStore`               | `true` while someone is present; read by `IdleService`                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `presence.assistant`                                                       | `AssistantService`              | What the voice assistant does where the panel is (`AssistantView`): `state`, `character`, the `words` heard and said while they are shown, and `lost` while it cannot be reached; `null` without one (see Voice assistants)                                                                                                                                                                                                                                                            |
| `presence.satellite`                                                       | `SatelliteService`              | The hub's own voice satellite (`SatelliteView`): `ready` and whether its `microphone` is on; `null` without one (see The hub's own voice satellite)                                                                                                                                                                                                                                                                                                                                    |
| `notifications.confirmations`                                              | `ConfirmationQueue`             | Pending non-UI requests awaiting local confirmation                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `plugins.providers`                                                        | `CapabilityStore`               | Capability id to provider instance ids                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `plugins.instances`                                                        | `PluginHost`                    | Per instance: status, reason, restarts, `provides`, `queries` and `commands` it answers, whether it serves `media`, `restricted`, its `level` adjustment when not 100 (ADR-036), and its configured widget templates (`widgets`)                                                                                                                                                                                                                                                       |
| `plugins.capabilities.<capability>`                                        | `CapabilityStore`               | The selected provider's `{ provider, data, updatedAt, stale }`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `plugins.merged.<capability>`                                              | `CapabilityStore`               | For `lists`, `timers`, `travel.time`, `transit.status` and `transit.departures`: every unrestricted provider's entry by instance id, for consumers that show all providers side by side                                                                                                                                                                                                                                                                                                |
| `plugins.byInstance.<instanceId>.<capability>`                             | `CapabilityStore`               | Every provider's own entry, restricted ones included, for widgets whose source mapping names it (ADR-029)                                                                                                                                                                                                                                                                                                                                                                              |
| `timers.items`                                                             | `TimerService`                  | Timers (`Timer`) keyed by id: state, label, duration, absolute `endsAt` or `remainingMs`, origin, and `totalMs` once it was given more time than it was set to                                                                                                                                                                                                                                                                                                                         |
| `timers.recent`                                                            | `TimerService`                  | Recently started timers (`{ label?, durationMs }`), newest first, one per label and duration, at most 6, for one-tap starts                                                                                                                                                                                                                                                                                                                                                            |
| `timers.source`                                                            | `TimerSource`                   | Where the timers are kept, for the admin remote (ADR-049): the `list`, or null for this hub alone; `why`; whether that list is `away`, and whether its satellite can be made quiet (`silences`); what comes `next`, once no timer runs or rings; whether an `assistant` is set up; and the `lists` to choose from                                                                                                                                                                      |
| `widgets.slideshows`                                                       | `PhotosService`                 | Per Photos element: the slide (items, `single`, `row` or `column`), pause, override, deck size, problem, settings                                                                                                                                                                                                                                                                                                                                                                      |
| `timers.suggestions`                                                       | `TimerSuggestions`              | Timer offers from plugins (`timers.suggest`) keyed by id: duration, label, origin, `offered`, `accepted` or `dismissed`                                                                                                                                                                                                                                                                                                                                                                |
| `media.session`                                                            | core (`media-session.ts`)       | What the hub itself plays, else what was paused last: source and title (see [Media commands without a player](#media-commands-without-a-player)); read by the layout, Now playing and MQTT discovery                                                                                                                                                                                                                                                                                   |
| `media.nowPlaying`                                                         | `MediaControlService`           | The Now playing choice (ADR-021 D4): effective player, the player it was found through, the room's members, item, position                                                                                                                                                                                                                                                                                                                                                             |
| `media.cleared`                                                            | `NowPlayingClear`               | The hub sources (`hub`, `cast`, `web`) whose paused media is cleared from Now playing, until it plays again or another item takes its place; a cleared player is passed over in `media.nowPlaying`                                                                                                                                                                                                                                                                                     |
| `media.castSource`                                                         | `MediaControlService`           | Whose stream an audio cast is: the player of the one `media.players` provider, default or not, whose hub player plays its own queue (`ownSource`), and whether that queue can go on (`next`) or back (`previous`); null for a cast from anywhere else, or when more than one claims it                                                                                                                                                                                                 |
| `media.cast`                                                               | `CastService`                   | The cast session from a cast target (DLNA): the media URL, class, metadata, sender, what the renderer should do (`desired`, `seek`, `muted`), whether the sender queued another item (`hasNext`), the most a sender may set the Media volume to (`maxVolume`) and what it reported; `null` when none                                                                                                                                                                                   |
| `media.hubPlayer`                                                          | `HubPlayerService`              | The hub player (ADR-030): queue, index, state, what the renderer should do, position, mute, repeat, the current stream (`src`, with `offsetSec` for one track of a multi-file book) and seeks; a `spoken.library` item has `source: "spoken"`, `owner`, `syncedSec` (the position last exchanged with its provider) and `heardAt` (when the hub last moved it); `caughtUp` says it moved to where it was listened to elsewhere, by Play or instead of a tap                            |
| `media.web`                                                                | `WebWidgetService`              | The web widget Now playing shows: widget and configured widget, app name and icon, title, artist, playing or paused, why it was paused, whether it is muted, whether it can go on (`next`) or back (`previous`), and whether it is in the background (ADR-033)                                                                                                                                                                                                                         |
| `media.video`                                                              | `VideoService`                  | The native video session (Watch widget): widget, item or channel, title, the current stream (`src`: URL, seek mode, audio and text tracks), what the element should do, mute, position, seeks, the channel or episode after it (`next`) and before it (`previous`), error                                                                                                                                                                                                              |
| `widgets.web`                                                              | `WebWidgetService`              | Live T3 web views by widget id, open or playing in the background (ADR-033): type, instance, partition, the URL to load, generation, scope, media bridge flag, zoom, minimum width, video cap, the frame the renderer reported (null in the background), whether the hub muted it, a media `control` and a `nav` action for the shell (ADR-033), which links to read of its page (`list`) and whether to play what someone chose (`start`; see Searching a web page)                   |
| `widgets.webStatus`                                                        | `WebWidgetService`              | What the shell reports per web widget: page, title, audible, media state, seconds played, whether Back and Forward can go anywhere, whether it has just come from another item (`previousItem`), loading, the last blocked host, crashed, why the core paused it, and how the volume bridge holds its sound (`soundControl`, ADR-036)                                                                                                                                                  |
| `widgets.webSound`                                                         | `WebWidgetService`              | Per instance, the last fallback the volume bridge reported when a web widget's level could not be fully applied: `element` or `muted` (ADR-036)                                                                                                                                                                                                                                                                                                                                        |

## Commands

Registered with the exposure from the approved v1 table (design 4.1).
[`test/registry.test.ts`](test/registry.test.ts) fails if an exposure drifts from that table
or a command outside it is exposed beyond `ui`.

| Command                                                                             | Exposure               | Arguments                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `widget.open`                                                                       | `ui`, `mqtt`, `voice`  | `type` (opens the type's default configured widget) or `configured` (a configured widget id, ADR-029), optional `target` (`targetId`, `zone` or `bandId`), `fresh`, and what to open on: `recipe` or `meal` for Recipes, `search` for Recipes, Music, Listen and web apps, `list` for Lists (see What an app opens on). By voice, only an app that Apps offers (see Voice assistants), or `among`: up to 50 configured widget ids, for the one last used, which `configured` in the result then names; and `play: true` with a `search`, to play the first thing found                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `widget.close`                                                                      | `ui`, `mqtt`, `voice`  | `widgetId`. Discards the widget and its state. By voice instead: `configured`, or the app last touched or opened, of those in `among` or of all; returns `{ configured }`, and fails with `none-open` or `not-open`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `widget.focus`                                                                      | `ui`, `mqtt`           | `widgetId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `widget.minimise`, `widget.reset`                                                   | `ui`                   | `widgetId`. Minimise keeps the widget for resuming; reset (Start over) forgets its state in place                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `widget.fullscreen`                                                                 | `ui`, `mqtt`           | `widgetId`, optional `expanded` (toggles when absent); labelled Expand                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `widget.move`                                                                       | `ui`                   | `widgetId`, `bandId`, `slotId`; edit mode only; swaps with the occupant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `widget.resize`                                                                     | `ui`                   | `bandId`, optional `slotId`, `weight` (0.25–8); edit mode only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `layout.apply`                                                                      | `ui`, `mqtt`, `voice`  | `layoutId`; by voice, `ambient` only (`not-allowed`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `layout.viewport`                                                                   | `ui`                   | `widthPx`, `heightPx`: the renderer's window; sets `layout.canvas` from its shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `layout.edit`                                                                       | `ui`                   | `active`; ends after 2 minutes without a change; needs the settings PIN when set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `display.wake`, `display.sleep`                                                     | `ui`, `mqtt`           | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `display.brightness`                                                                | `ui`, `mqtt`           | `pct` (0–100)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `timer.start`                                                                       | `ui`, `mqtt`           | `durationMs` (1 s to 24 h), optional `label` (40 characters), `origin` (`widgetId`, `step`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `timer.pause`, `timer.resume`, `timer.cancel`                                       | `ui`, `mqtt`           | `timerId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `timer.dismiss`                                                                     | `ui`, `mqtt`, `voice`  | `timerId`; finished timers only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `timer.label`                                                                       | `ui`                   | `timerId`, `label` (a label can be added after starting, design 4.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `timer.extend`                                                                      | `ui`                   | `timerId`, `byMs` (1 s to 24 h): more time for a timer that has not finished, else `finished`; at most 24 h are left then, else `too-long`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `timer.suggestion.accept`                                                           | `ui`, `voice`          | `suggestionId`, optional `widgetId` (without it, the app that shows the recipe), `label`: starts the offered timer (design 4.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `timer.suggestion.dismiss`                                                          | `ui`                   | `suggestionId`: declines an offer (no UI uses it since the offers have their own space)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `recipe.step`                                                                       | `voice`                | `to`: `next`, `previous` or the number of a step, from 1 (see Cooking by voice)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `recipe.read`                                                                       | `voice`                | `what` (`step`, `ingredients`, `step-ingredients`), optional `ingredient`, `recipe`: what to read aloud (see Cooking by voice)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `widget.results`                                                                    | `ui`                   | `widgetId`, `results` (`{ id, name }`, at most 200): what the app lists to choose from now, or an empty list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `results.open`                                                                      | `voice`                | `item`: the id of something that is listed (see Choosing from the screen)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `plugin.<pluginId>.<name>`                                                          | `ui`                   | `instanceId` plus the plugin's declared arguments (ADR-011), for example `plugin.mealie.add-recipe-to-list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `notify.raise`                                                                      | `ui`, `mqtt`, `plugin` | A `Notification` (design 4.4); MQTT `alarm` and `interrupt` need an allowlisted source; plugins need a grant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `notify.dismiss`                                                                    | `ui`, `mqtt`           | `id` or `key`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `notify.silence`                                                                    | `ui`, `voice`          | none: end the sound of the alarm notifications and the chime that sound now, which stay on screen (see Notifications)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `notify.act`, `notify.seen`, `notify.archive`                                       | `ui`                   | `id` and `actionId` (runs the action's command through the registry); none; `id`, or none to archive every ended notification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `entities.call`                                                                     | `ui`, `mqtt`           | `entity`, `action`, optional `data` (2 KB, no entity ids): an action on an `entities` entry, routed to its provider (see Entities)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `layout.resume`, `presence.activity`                                                | `ui`                   | none: the dock's Resume chip; touch activity reported by the UI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `satellite.listen`, `satellite.stop`, `satellite.microphone`                        | `ui`                   | none; none; `on`. They fail with `unavailable` without a satellite that can be used now, and `satellite.listen` with `microphone-off`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `widget.hold`, `widget.snapshot`                                                    | `ui`                   | `widgetId` and `holds` or `snapshot` (16 KB maximum, never credentials)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `confirmation.approve`, `confirmation.reject`                                       | `ui`                   | `requestId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `settings.update`                                                                   | `ui`                   | The panel's own `settings.core` fields (`PANEL_SETTINGS_PATCH_SCHEMA`): `locale`, `timeZone`, `theme`, `timerSound`, `highContrast`, `reducedMotion`, `pinnedApps`, `appOrder`, `showUnavailableApps`, `noticeTopPct`, `reachZones`, `mounting`, `setupDone`, `skipBackSec`, `skipForwardSec`, `timerPresetsMin`; `reachZones` is checked by the layout (see Layout editing); `pinnedApps` by `ConfiguredWidgets` (see Configured widgets): pinned apps are distinct configured widget ids, at most `MAX_PINNED_APPS` (6). `appOrder` (the order of the Apps menu; empty is the default) holds distinct ids (`invalid-app-order`); unknown ids are ignored, apps not named follow. The rest (`widgets`, `audioProcessing`, `specialTheme`, `specialThemeYearly`, `remoteResumeMin`, `logLevel`, `mqttNowPlayingTitles`, `assistantWords`, `assistantMedia`, `timerSource`) only the admin remote sets, through `SettingsService.update` with `SETTINGS_PATCH_SCHEMA` (ADR-029); `widgetTemplatesApplied` only by the core |
| `layout.insert`                                                                     | `ui`                   | `type` (a new element) or `from` (`bandId`, `slotId`), and `into` (`bandId`, `index` among its other elements) or `newBand` (`zone`, optional `beforeBandId`; else last in the zone); one step, undoable; a band left empty by a move goes; edit mode only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `layout.remove`                                                                     | `ui`                   | `bandId`, `slotId`: an element and its slot; edit mode only; undoable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `layout.remove-band`                                                                | `ui`                   | `bandId`: the band and its elements; not the working layout's widget band or status strip; undoable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `layout.split`                                                                      | `ui`                   | `zone` (`stretch` or `adult`), `bottomPx`: where this layout's bands of that zone end; edit mode only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `layout.configure`                                                                  | `ui`                   | `bandId`, `slotId`, and `scroll` (per-element scrolling) and/or `options` (the element's own settings, checked against its type's `ElementDecl.options`, ADR-025); edit mode only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `layout.reset`, `layout.undo`                                                       | `ui`                   | none: restore the default (the administrator's, else the shipped template; undoable); undo the last insertion, removal or reset of this edit session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `layout.fit-zones`                                                                  | `ui`                   | `stretchBottomPx`, `adultBottomPx`: turn on scrolling where those custom zones need it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `lists.add`                                                                         | `ui`                   | `list`, `text` (trimmed, 1–200 characters): routed to the list's provider (ADR-023)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `lists.check`, `lists.uncheck`, `lists.remove`                                      | `ui`                   | `list`, `item`: routed to the list's provider (ADR-023)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `reminders.add`                                                                     | `ui`                   | `kind` (`alarm`, `reminder`), `at` (local date and time), `rooms` (none: the whole home), optional `text`, `days`, `person`: routed to the provider (ADR-051)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `reminders.change`, `reminders.cancel`                                              | `ui`                   | `reminder`, and `every` for one that repeats (false: only its next time); a change has all the fields of `reminders.add` but `kind`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `reminders.done`, `reminders.again`                                                 | `ui`                   | `reminder`: answer one that is due, or have it again in ten minutes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `media.play`, `media.pause`, `media.stop`                                           | `ui`, `mqtt`, `voice`  | optional `player` (a `media.players` id, or `hub`), `ui` only; without it, what plays on the hub, else what was paused last (see Media commands without a player). `media.play` also an optional `kind`, not over MQTT                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `media.seek`                                                                        | `ui`, `mqtt`           | optional `player`, `seconds` (0 to a week); for the hub player also `exact` (a chapter's own place) or `relative` (a skip, ±1 day)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `media.next`, `media.previous`                                                      | `ui`, `voice`          | optional `player`, `ui` only; without it, what comes after or before what plays on the hub (see Skipping and muting)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `media.mute`                                                                        | `ui`, `voice`          | `muted`: the sound of what plays on the hub (see Skipping and muting); a speaker's own mute is `media.volume`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `media.enqueue`                                                                     | `ui`                   | `player`, `item` (a `media.library` id), optional `mode` (`play`, `next`, `add`), `startItem`, `startSec` (hub player)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `media.shuffle`, `media.repeat`                                                     | `ui`                   | `player`, and `on` or `mode` (`off`, `one`, `all`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `media.queue-play`, `media.queue-remove`                                            | `ui`                   | `player`, `entry` from its queue (see Player queues)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `media.volume`                                                                      | `ui`                   | `player` (required), `level` (0–100) and/or `muted`: a speaker's own volume (ADR-021); the hub's is `audio.volume`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `audio.volume`                                                                      | `ui`, `mqtt`, `voice`  | `category` (`master`, `media`, `alarms`, `notifications`), and `level` (0–100) or, for `media` and not over MQTT, `step` (−100 to 100); MQTT and voice may set `media` only (ADR-036, see Audio output)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `audio.refresh`                                                                     | `ui`                   | none: list the outputs again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `media.report`                                                                      | `ui`                   | `generation`, `event`, `positionSec`, optional `code` (an error's): the hub player's audio element reports (ADR-030)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `photos.next`, `photos.previous`, `photos.pause`, `photos.resume`, `photos.restore` | `ui`, `mqtt`           | optional `element` (a photo element's slot); `restore` ends a `photos.show` override                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `photos.show`                                                                       | `ui`, `mqtt`           | one of `person`, `album`, `tag`, `place` (a name) or `source` (`kind`, `id`), optional `target` (`slideshow`, `widget`), `minutes` (1–1440), `element`; temporary, never saved                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `photos.configure`                                                                  | `ui`                   | `element`, `settings` (sources, `order`, `intervalSec` 10–600, `pair`, `caption`, `motion`, `videos`, `pauseWhenDimmed`); needs the settings PIN when set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `video.play`                                                                        | `ui`                   | `widgetId`, `id` (item, channel with `live`, or a video among photos with `photo`, which keeps no place), `title`, optional `detail`, `artworkUrl`, `startSec`, `audioTrack`, `subtitle`: play in that widget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `video.report`                                                                      | `ui`                   | `generation`, `event`, `positionSec`, optional `durationSec`: the Watch widget's video element reports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `video.media`                                                                       | `ui`                   | `widgetId`, `action` (`play`, `pause`, `stop`, `seek`, `next`, `previous`), and `seconds` for `seek`: the buttons for the video in that widget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `web.frame`                                                                         | `ui`                   | `widgetId`, `frame` (`x`, `y`, `width`, `height`, `zoom`) or null: where a web widget's view goes, or hide it (ADR-033)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `web.reload`                                                                        | `ui`                   | `widgetId`: load the page again (Try again after a crash)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `web.media`                                                                         | `ui`                   | `widgetId`, `action` (`play`, `pause`, `stop`, `next`, `previous`): Now playing's controls for one web widget, open or in the background; `stop` ends a background view (ADR-033)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `web.navigate`                                                                      | `ui`                   | `widgetId`, `action` (`back`, `forward`, `reload`): the frame's Back, Forward and Reload in the page's own history (ADR-033)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `web.type`                                                                          | `ui`                   | `widgetId`, and `text` (1–32 characters) or `key` (`Backspace`, `Enter`); never stored or logged (see Typing into web widgets)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `web.open-item`                                                                     | `ui`                   | `id` (`<instanceId>/<id>`), `from` (the widget it is opened from) (see Opening an item)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `media.rate`                                                                        | `ui`                   | `player` (`hub`), `rate` 0.75–2: speed for a spoken item (ADR-030)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `media.clear`                                                                       | `ui`                   | `source` (`hub`, `cast`, `web`, `player`): take what is paused out of Now playing; a cast or web app is stopped too                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `media.catch-up`                                                                    | `ui`                   | none: move a paused spoken item to where it was listened to elsewhere; sent by a widget showing it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `cast.report`                                                                       | `ui`                   | `generation`, `state`, `positionSec`, optional `durationSec`, `error`: the renderer's cast player reports progress                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `cast.media`                                                                        | `ui`                   | `action` (`play`, `pause`, `stop`, `seek`, `next`), and `seconds` for `seek`: the buttons for the cast                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `cast.answer`                                                                       | `ui`                   | `id` (the open question), `answer` (one it offers: `once`, `always`, `block`, `full`, `adult`, `shared`, `sound`, `target`, `refuse`), optional `targetId` (see Cast questions)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `system.check-updates`                                                              | `ui`                   | none: check GitHub Releases now; downloads nothing (ADR-026, ADR-045)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `system.update`, `system.rollback`                                                  | `ui`                   | none: download, verify and install the update, or go back to the kept earlier version, through the system helper; need the settings PIN when one is set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `system.skip-update`                                                                | `ui`                   | `version` (the one on offer), `skip`: stop announcing it, or announce it again; needs the settings PIN when one is set (ADR-045)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `system.leave-safe-mode`                                                            | `ui`                   | none: restart with plugins (see Safe mode and watchdog)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `plugin.restart`                                                                    | `ui`                   | `instanceId`: Try again for a plugin instance that is down, with the settings and keys saved since it started                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `wipe.start`                                                                        | `ui`                   | optional `seconds` (10–600, default 60)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `wipe.extend`, `wipe.end`                                                           | `ui`                   | none: add 30 s; end wipe mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pin.set`                                                                           | `ui`                   | `pin` (4–8 digits), `current` when one is set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pin.clear`                                                                         | `ui`                   | `current`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pin.unlock`, `pin.lock`                                                            | `ui`                   | `pin`; none (see Wipe mode and the settings PIN)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `wifi.reveal`                                                                       | `ui`                   | none: returns `{ password }` of the guest network (null when open) to the caller only; fails with `not-set` without a network. Not gated by the settings PIN                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

`widget.minimise`, `widget.reset`, `timer.label`, `timer.extend`, `notify.act`, `notify.seen`, `notify.archive`, `layout.resume`, `presence.activity`, `satellite.*`, `widget.hold`, `widget.snapshot`, `confirmation.*`, `settings.update` and the `layout.*` editing commands are not in the v1 table, so they are UI-only, as the design requires.

Results are `CommandResult`: `ok` with a value, `pending` with a `requestId`, `rejected`
(`unknown-command`, `not-exposed`, `not-granted`, `invalid-args`, `rate-limited`, `rejected`,
`expired`, `cancelled`) or `failed` with a code such as `zone-busy`, `layout-locked`,
`not-closable` or `internal`. A failure may carry `facts`: what whoever asked can say of it, such as the
name of the recipe that is at its last step. Handler errors never reach the caller as exceptions, and internal
error messages are not exposed.

Arguments are validated by the in-house JSON Schema subset in [`src/schema.ts`](src/schema.ts),
which refuses unsupported keywords when a command is registered.

## Local confirmation policy

The design leaves the timeout and coalescing policy to implementation
([`src/commands/confirmations.ts`](src/commands/confirmations.ts)):

- a pending request expires after 2 minutes and never runs;
- an identical request (same source, command and arguments) joins the pending one;
- at most 3 pending requests per source and 10 overall; more are rejected as `rate-limited`;
- only the `ui` channel can approve or reject.

## Placement rules

Implemented in [`src/widgets/service.ts`](src/widgets/service.ts) from design 4.2 and ADR-015:

- Targets are computed for the current layout. The stretch zone never has one. In an
  ambient layout the adult and shared zones are one `zone` target each (`zone:adult`,
  `zone:shared`), and naming one of its bands means that band's zone.
- A request without a target opens in the adult zone. Without an explicit target, a free target
  is preferred, then the least recently used widget that does not hold the view; if every
  widget there holds, the result is `zone-busy`. A remote request naming an occupied target that
  holds also fails with `zone-busy`. The person at the panel may replace a held widget.
- By voice, a request without a target tries the adult zone and then the shared one, so that an app
  can open beside one in use. An app that is open already is focused where it is.
- Opening into a band replaces everything in it. Replaced and minimised widgets are kept for
  their type's resume window, then forgotten; closed widgets are discarded at once; glance widgets and layout elements are not kept.
- Over an ambient layout an app gets its own band, `app-adult` or `app-shared` (`app: true`),
  added to `layout.current` when it opens and removed when it goes. The layout's own bands keep
  their elements underneath. App bands are never saved in a template and refuse editing commands
  (`widget-open`).
- `layout.apply` (Home) is a full return to the saved layout.
- Closing or minimising the last widget in a band restores that band's layout elements from the template.

## Configured widgets

Implemented in [`src/widgets/configured.ts`](src/widgets/configured.ts) and the widget service,
from [ADR-029](../../docs/adr/ADR-029-configured-widgets-and-source-mapping.md):

- A configured widget is what the dock and Apps show, what `pinnedApps` names and what
  `widget.open` opens. Each launchable type has a default one whose id is the type id; the administrator
  may hide it, rename it, change its icon and map its sources, but not remove it. Added ones
  (ids `[a-z0-9-]`, at most 64 stored) can be removed. `settings.core.widgets` stores only the
  additions and changes; `settings.widgets` publishes the full list.
- A widget type uses `requires` and `optional` capabilities. Each may map to `default`,
  `prefer` (one to eight instances, the first that is not down is used) or, for merged
  capabilities (`lists`), `all` (the listed instances, or every unrestricted one when none is
  listed). A mapped capability never falls back outside its mapping: with every listed instance
  down it resolves to nothing and the widget shows its unavailable state.
- Setting `widgets` (the admin remote, through `SettingsService.update`; the panel's
  `settings.update` command rejects the field as `invalid-args`) refuses (`invalid-widgets`) a type that cannot be opened, an id that is
  another type's, hiding an added app, a capability the type does not use, `all` for a
  capability shown one source at a time, or an instance listed twice. `pinnedApps` must name
  existing configured widgets (`invalid-pinned-apps`).
- A type with `needsData` (Reminders) is offered only while a provider has data, not as soon as an instance that could
  provide it is set up.
- An app instance records its `configured` id (absent for a type's default one, and on
  instances from before ADR-029). Resume is per configured widget. Removing a configured widget
  closes and discards its widgets.
- When a `prefer` mapping resolves to a different instance from the one an app instance last
  used (`sources`), an open widget starts over (`generation` increases, its snapshot is dropped,
  `widget.sourceChanged`) and a kept one is discarded. While nothing resolves, nothing changes.
  Default mappings never restart a widget: ids carry their instance, so they keep working when
  the core's choice changes.
- Queries made for a widget carry its id (the bridge's `query` message has `widgetId`). For a
  mapped capability the query goes only to the resolved instances, and ids of any other instance
  are refused with `not-allowed`. Without a mapping it is routed as before. The core names the
  instances itself when it asks for an app that is not open, such as to open it on a recipe.
- An app whose plugin is not running has no known type. It is stored unchanged, never shown, and does not
  stop other apps or the dock from being saved. At start, web widget apps and pins of instances that
  are no longer configured are removed.
- **Glance-only apps** (ADR-034): a type that is `configurable` but not `launchable` (Commute) has
  configured widgets too, marked `glanceOnly`. They are never opened, pinned, hidden or listed on the panel.
  Their sources are `default` (every source) or `all`, and `items` chooses what each capability shows. An
  element of such a type takes its sources from the app its `app` setting names, else its type's own;
  when that app is gone it resolves to no sources. A deleted instance stays the mapping when it was the
  only one, so a page never goes back to every source.
- A restricted instance is never a default or merged source. Once some configured widget maps
  it, its ids are reachable by commands (`lists.*`, `entities.call`, player commands) and by
  queries without a widget id, so the hub player can load an item the widget handed it.
- **Templates:** a plugin's `hello` may declare `widgets` (`WidgetTemplate`: `key`, `type`,
  `name`, `icon`, `capabilities`, and `restricted` to apply only to restricted or unrestricted
  instances; at most 8). The first time an instance reports one, the core adds a configured
  widget with those capabilities mapped to the instance, and records `<instanceId>/<key>` in
  `settings.core.widgetTemplatesApplied` so a widget the administrator removed does not come back.
- `forgetInstance` (the shell calls it when an instance is deleted from `config.jsonc`, and
  `forgetMissing` at start-up) drops the instance from every mapping. An added configured widget
  left with a required capability mapped to nothing is removed and unpinned; a type's default
  one goes back to the core default for that capability. A disabled or restarting instance keeps
  its mappings.

## What an app opens on

`widget.open` may say what to open an app on. The app's type reads these arguments
(`OpenResolver`, [`src/widgets/model.ts`](src/widgets/model.ts)) first, and nothing opens when they name nothing.
An argument that the type does not take fails with `unsupported-args`.

| App           | Argument                                                        | Opens on                              | Failures                                         |
| ------------- | --------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------ |
| Recipes       | `recipe`: a prefixed `recipes` id, or a name                    | That recipe                           | `no-recipe`, `ambiguous`                         |
| Recipes       | `meal`: `today:<meal>`, and `recipe` to say which of the meal's | What is planned, at the planned scale | `no-meal`, `meal-without-recipe` (fact: `title`) |
| Recipes       | `search`: words                                                 | What is found                         | `nothing-found`                                  |
| Lists         | `list`: a prefixed `lists` id                                   | That list                             | `unknown-list`                                   |
| Music, Listen | `search`: words                                                 | The search page, at once              | `unavailable`                                    |
| A web app     | `search`: words; by voice also `play`                           | The site's page of results, at once   | `unsupported-args`, when its site has no search  |

[`src/services/recipes.ts`](src/services/recipes.ts) also fails with `unavailable` when the provider cannot be asked,
and so does [`src/services/search.ts`](src/services/search.ts) while an app has no library. The fact `app` then says which
app it was. MQTT may neither search nor open a list, and only a request by voice may have `among` or `play` (`invalid-args`).

- **The result has `opened`** (`VoiceOpened`, `@skyhold/sdk`): the `app`, and the `name` of the recipe, the list, the
  words searched for or, with `playing`, the video that plays.
- **A name counts as people say it** (`meantBy`, `@skyhold/sdk`). "The", "a" and "recipe" do not matter, nor
  whether it is one or several, and every other word has to be in the recipe's name. A recipe called just that
  is the one that is meant.
- **When several fit,** or a meal has several recipes, someone who asked by voice sees them and gets them as
  `choices`, in the order shown. On any other channel, a name fails as `ambiguous`, with up to five of them in
  the message, and a meal opens its first recipe.
- **A search that takes longer than 2.5 seconds** has `opened.search` `running`: the app is open, and shows what is
  found when it is there.
- **Music and Listen** open before there is an answer, and make the search themselves. The core makes the same one
  to know how it goes, and one answer does for both (see Capability queries and media). `opened.search` is `nothing`
  or `failed` when there is nothing to show. Recipes asks first, and opens nothing when nothing is found.
- **By voice a request may leave open which app it is for.** With `among`, it is the one of those last used, also
  when it was closed since; else the first of them. One of a restricted instance, such as the children's library,
  counts only while it is open, or when there is no other. A search without any of `among`, `type` and `configured`
  is for the app last touched or opened, of those open that can be searched, else for the only one there is. With
  several it fails as `which-app`, with none as `unknown-widget`. An app that cannot be searched, or whose library
  has no search, does not count.
- **The household's own app** takes the place of a default one that shows the same and has no name of its own
  (`ConfiguredWidgets.ownAppFor`): "Sam's books" for Listen. The two are then one app to choose from.
- **An app that is open or kept** goes on from what it was on, unless `fresh` is given. The snapshot of
  Recipes (`RecipeSnapshot`) has the recipe with its step, scale and ticks; the list that it was chosen from;
  and up to three other recipes that someone was in the middle of. Each of these comes back as it was left when it
  is opened within 3 hours.

## Choosing from the screen

[`src/services/results.ts`](src/services/results.ts) (ADR-047). An app that lists things to choose from says
which with `widget.results`, and that it lists nothing once it shows something else. `results.open` opens one
of them, for "the second one". It has to be listed by the app last touched or opened that lists anything
(`not-listed`), and the answer is that of `widget.open`. Recipes, Music and Listen list what a search or browsing
found, and in an album or a series what is in it. They open what is chosen and do not play it. A web app lists what
its page does, and plays it.

### Searching a web page

[`src/widgets/web-search.ts`](src/widgets/web-search.ts)
([ADR-050](../../docs/adr/ADR-050-reading-web-app-results.md)). A web widget's declaration may have `search`, with
addresses of pages at its start page's origin: the one with the `results`, whose parameter is the words; that of an
`item`, whose parameter tells it from the others; and `itemPaths`, the beginnings of other pages of such items.
`finds` says what they are. It needs `media: true` and does nothing on a mobile site.

- **`search` loads the page of results,** whatever the app was on before.
- **The list is read from the page** while the app is on the screen, on that page, and a voice assistant has a grant
  for `widget.open` or `results.open`. Then `widgets.web.<widgetId>.list` says which links to look for, and the shell
  calls `core.web.read(widgetId, page, links)` with those there are, in the order that a screen reader goes through
  them. A page that has changed since is ignored.
- **It is a page's text, so it is not trusted.** A name becomes one line of up to 200 characters, at most 200 are
  kept, and only the address of an item at the site is ever followed. What is listed is in no log or saved state,
  and is gone with the page. An item that is listed twice is two, the second with `/2` after its id.
- **Whoever asked hears** that there is something to choose from as soon as the page lists anything. After 2.5
  seconds `opened.search` is `running`, or `unread` when the page has been there for a second and nothing on it could
  be read. It is `failed` when the page cannot be loaded.
- **With `play`,** the first item of the `item` address plays, and `opened` has its `name`. The answer comes after 3.5
  seconds at the latest. From then on one of `itemPaths` will do, and what is found within 15 seconds still plays.
- **An item that was chosen** is loaded at the address that the page has for it, which may also say what follows it;
  one of `itemPaths` at the `item` address. Once the page shows it, `widgets.web.<widgetId>.start` has the shell press
  play, until it plays, someone goes on to another one, or 20 seconds have passed. Until then it counts as playing:
  `media.web` has its name, the hub's mute is over, and pause, stop and the doorbell end the start.

## Layout geometry

[`src/layout/resolve.ts`](src/layout/resolve.ts) turns the current layout into band rectangles:
fixed bands keep their height, flexible bands share their zone by weight, collapsible bands with
nothing to show collapse, and free space in a zone goes to a `growsUp` band directly below (whose
grown part is read-only), else to the zone's last band, else to the band above. Zones are
computed from the mounting height in [`src/layout/zones.ts`](src/layout/zones.ts), or taken from
custom boundaries. Each resolved band reports `minHeightPx` (the largest minimum among its slots,
a scrolling element counting as `SCROLL_MIN_PX`, 160 px) and `tooSmall`; each slot reports
`scroll`, `contentHeightPx`, `minWidthPx` and, for an unknown element type, `unavailable`.
Minimums do not change the geometry, except next to an app.

Expand never covers the status strip. Over an ambient layout the resolver adds one (`app-status`,
`STATUS_STRIP_PX`) above an app expanded to the top; its instance exists only while one is expanded.

With an app over an ambient layout
([ADR-015](../../docs/adr/ADR-015-band-layout-and-reach-zones.md))
the reach zones, not the layout's splits, place each app: exactly its own zone, unless nothing
shows in a neighbouring one. Bands in a zone an
app takes are left out of `layout.resolved`, and the others are scaled to the rest, keeping
minimums while there is room. A slot there may report `scroll` although its setting is off, and
`scale` (below 1) when it is drawn smaller because its minimum does not fit. While editing, the
resolved layout is the layout alone, with each app's band present as `suspended`: the renderer
keeps it mounted but hidden.

## Layout editing

From [ADR-024](../../docs/adr/ADR-024-configurable-ambient-layout.md), in
[`src/widgets/service.ts`](src/widgets/service.ts), with the fit checks in
[`zone-fit.ts`](src/widgets/zone-fit.ts) and the commands in [`commands.ts`](src/widgets/commands.ts):

- A widget type is a layout element when its catalog entry has `element` (`ElementDecl`):
  `recommendedZones` (advice only), `minHeightPx`, `minWidthPx`, `scroll`
  (`unsupported`, `off` or `on` by default) and `multiple`. Elements may be placed in any zone;
  app widgets still never go in the stretch zone.
- Each slot of a layout records its `element` type and `scroll` setting. A slot whose type is
  unknown keeps both, so the element returns when its type does. Documents from before ADR-024
  are migrated on restore.
- Edit mode never removes or replaces a widget someone opened (`widget-open`). `layout.remove`,
  `layout.remove-band` and `layout.reset` save one undo step, cleared when edit mode ends.
  So does `layout.insert`, which checks the place fully before it changes anything.
- A slot saves `instanceId` when its element was moved there, so the element keeps its identity
  and what is stored by it (a slideshow's settings).
- `widget.resize` refuses to shrink a band below its minimum (`too-small`) after each call, so a
  renderer moving a boundary sends the growing band's weight before the shrinking one's. The
  renderer stops handles where the core would refuse: band and slot minimums, the weight range,
  and for a zone boundary the minimum of every flexible band in both zones.
- A layout's `splits` move where its bands of two zones meet, without changing the reach zones.
  `layout.split` refuses a band below its minimum (`too-small`) and a boundary past the next one
  or the dock (`out-of-order`). Splits are saved with the layout, kept when the reach zones
  change, and set by `layout.reset` to the default's: none for a shipped template, both
  boundaries for an administrator's default, which records them when it is set. `layout.resolved.spans` gives the spans in effect.
- Changing `reachZones` is validated by `WidgetService.validateZones`: the shared zone must hold
  the dock plus 320 px (`zone-too-small`). Every saved layout must fit its zones counting each
  band's minimum. When it fits only if more elements scroll, the code is `needs-scrolling` and
  `layout.fit-zones` turns that on; otherwise `layout-does-not-fit`.
- The dock shows running and finished timers whenever no timers element is in a shared-zone band.

## Timers

[`src/services/timers.ts`](src/services/timers.ts) (design 4.5). A running timer stores its
absolute end time; a paused one its time left. Timers persist immediately on every transition
(not debounced) and survive a restart; a timer that ended while the app was off finishes at
start-up. A finished timer stays `finished` until dismissed, and emits `timer.finished` for the
alarm. Cancelled and dismissed timers are removed, which the MQTT bridge will publish as an
empty retained payload. No more are started here once there are 20.

A timer that is given more time keeps its `durationMs`, as it was set. `totalMs` is the longest that it ever had
left, which its progress is shown against.

**Where timers are kept** ([`src/services/timer-source.ts`](src/services/timer-source.ts),
[ADR-049](../../docs/adr/ADR-049-one-timer-source.md)). `settings.core.timerSource` is `{ use: "automatic" }`, the
default, `{ use: "hub" }`, or `{ use: "list", list, own? }` with the id of a list that a provider of `timers` has.
`own` says that the list is that of this hub's satellite, for when no assistant says so. Automatic is the list whose
`satellite` is the one that `assistant.presence` gives while a `voice` instance is set up, and this hub otherwise.
It moves only while no timer runs or rings, and not for something that is not known just then, such as in the first
30 s after a start. A choice is followed at once. `timers.source` says what is in use and why.

**On a list** ([`src/services/timer-list.ts`](src/services/timer-list.ts)). `TimerService` counts and rings for
every timer, so nothing that someone does here waits for the list. `ListedTimers` keeps the two the same:

- What is done here is asked of the list's provider (`timers.start`, `timers.pause`, `timers.resume`,
  `timers.extend`, `timers.cancel`, in [the SDK](../sdk/src/timers.ts)). What is done there is done here, with the
  same events as for a command, and with `timer.restarted` when a timer that rang was given more time.
- While the list cannot be reached, timers go on here. Once it can, a timer that was changed here is changed there to
  match. Any other follows the one there.
- A timer that is missing from the list was removed. If the list's `since` is another, it was lost instead: it is put
  back when the list is that of this hub's satellite, unless the satellite keeps its timers itself (`keepsOwn`).
  Then it stays here alone.
- A list is asked for the same thing at most 6 times. After that a timer stays here alone, or follows the list. A
  timer with 5 s or less left is not added any more.
- The timers of another satellite's list leave the hub when that list has been away for 30 s. They come back with
  their names and origins.
- On the list, a timer goes by the part of its label before " · ", so a recipe's timer has the recipe's name. A name
  from the list starts with a capital here. Another label, the origin and the recent timers are kept only here.
- Stopping the last timer that rings here silences the satellite (`timers.silence`), where the list says whether it
  rings. When the satellite goes quiet, the timer is dismissed here too, unless it stopped by itself after about a
  quarter of an hour.

[`test/timer-list-orders.test.ts`](test/timer-list-orders.test.ts) tries this with everything that can happen, in
random orders. `SEQUENCES` and `FIRST` in the environment say how many orders and from which one.

**Suggestions** ([`src/services/timer-suggestions.ts`](src/services/timer-suggestions.ts)): a
plugin's `timers.suggest` (1 s to 24 h, a label, an origin of its own `recipe` and `step` ids)
becomes an offer at `timers.suggestions`, with the recipe id prefixed by the instance. Offers
are not persisted and are forgotten after 6 hours (at most 50). An offer is identified by its
origin and duration, so one step can offer several timers; a repeat offer updates the label of
one still offered and is ignored once accepted or dismissed. Accepting starts
the timer through `TimerService` with the widget and step as origin, without adding it to the
recent timers.

A kept Recipe widget is not dropped while a timer whose origin is that widget exists
(`keepWhileTimers` in the catalog). A timer accepted by voice has the app that shows its recipe as its
origin, so this holds for it too.

## Cooking by voice

[`src/services/open-recipe.ts`](src/services/open-recipe.ts) (ADR-047). `recipe.step` and `recipe.read` are about
the recipe on screen: with two Recipes apps open, the one last touched or opened that is on a recipe. Both answer
with a `RecipeReading` (`@skyhold/sdk`), which says what the panel shows, without its Markdown: the recipe's
name, and either a step with its number, how many there are and its text, or ingredients, one to a line, at
the scale on screen.

- **`recipe.step`** shows the step and starts cooking if nobody has: `next` is then the step that **Start** would
  show. It counts as a touch of the app (`widget.focus`).
- **`recipe.read`** changes nothing on screen. With `ingredient`, it gives only what is called that; one that
  several parts of the recipe use comes once for each, with the part's name. With `recipe`, it reads only if
  that is the one on screen.
- **Failures:** `no-recipe-open`; `first-step`, `last-step`, `no-steps` and `no-such-step` (which also has how
  many `steps` there are); `no-ingredients` (also the `step`, when it was about one) and `no-ingredient`;
  `other-recipe`; `unavailable`. Whenever there is a recipe, `facts` has its name.

## Notifications

[`src/services/notifications.ts`](src/services/notifications.ts) (design 4.4,
[ADR-038](../../docs/adr/ADR-038-notification-timeouts-and-center.md)). Every notification
times out by default. Default lifetimes, set by the shell from `notifications` in
`config.jsonc`: info 5 s, notice 5 minutes, alarm 10 minutes, interrupt 10 minutes; `null`
means never. A notification's `expiresAt` comes from its own `timeoutMs` or that default when
it is raised (`null`: it stays until dismissed or acted on); policy changes apply only to later
ones. The highest urgency wins; interrupts queue behind the active one, oldest first. A repeated
`key` updates the notification in place without a new `notification.raised` event, and starts
its timeout again, except an interrupt's. An interrupt with `downgradeAfterMs` becomes a notice
with `downgradedAt` set, and keeps its `expiresAt`, so it still ends at the interrupt's timeout
from the ring.

Every notification that ends goes to `notifications.history`, newest first, with how it ended,
except info toasts raised on the `ui` channel: those confirm what the person at the screen just
did (the UI's `useToast`), so they are not kept. Those that `expired` or were `replaced` are
`unattended` and count toward `unseen` until `notify.seen`. `notify.archive` removes one entry,
or all of them without an `id`. At most 100 are kept, and entries are archived 7 days after they
ended. The history is saved as the `notification-history` document, which is not in
`DOCUMENT_VERSIONS` or backups. Each notification records its `channel`. At
most 50 notifications are active; the oldest info, then notice, makes room. A finished timer
raises an alarm keyed `timer:<timerId>`, ended when the timer is dismissed or cancelled.

What the history leaves out
([ADR-044](../../docs/adr/ADR-044-alarm-ringing-and-center-contents.md)): timer alarms
(`isTimerAlarm`), and interrupts when the policy's `keepInterrupts` is false. A new interrupt
removes the history entry of an earlier one with the same `key` that ended at most a minute
before, or that it replaces, so one visitor leaves one entry.

[`src/services/alarm-ringer.ts`](src/services/alarm-ringer.ts) publishes what sounds now at
`notifications.ringing`: `{ category }` (`alarms` for a finished timer, else `notifications`, the
volume it plays at) or null. An alarm rings for `ringForMs` (null, the default: until dismissed),
is quiet for `ringAgainAfterMs` (default 5 minutes, null for never) and rings again, counted from
when it started. A finished timer rings by its own state, not its notification's timeout. While
one rings the display does not turn off, ringing again wakes it, and so does a `display.sleep`.
The shell sets the policy from `notifications.alarms` in `config.jsonc`.

[`src/services/interrupt-chime.ts`](src/services/interrupt-chime.ts) publishes the chime of an
interrupt at `notifications.chime`: `{ seq }` for 4 seconds from when it is raised, else null. The
renderer plays it each time `seq` changes. An update in place does not chime, and ending or
downgrading the interrupt ends its chime. One raised while the display is off, or before the
display's own output is back after a wake, chimes again when that output is back, or half a minute
after the wake at the latest.

`notify.silence` ends what sounds now, except timers, which are dismissed instead: an alarm
notification stays quiet until it ends, and an interrupt does not chime again. Both stay on screen. With
nothing to silence it fails with `nothing-sounding`.

The MQTT allowlist for `alarm` and `interrupt` is checked against the call's `source`
(`mqtt:<clientId>`). How the MQTT bridge establishes a trustworthy client identity is part of
the bridge design: MQTT does not tell a subscriber who published a message.

## Alarms and reminders

[`src/services/reminders.ts`](src/services/reminders.ts) (design 4.4 and 8.6,
[ADR-051](../../docs/adr/ADR-051-alarms-and-reminders-from-the-assistant.md)). The core keeps none. The provider of
[`reminders`](../sdk/src/reminders.ts) says what is due here, what was answered and what is coming.

- **One that is due** is a notice keyed `reminder:<id>`, once. Its `reminder` (`at`, `person`) and its action ids are
  for the renderer to word; no command can set `reminder`. It wakes the display, and chimes unless it is `aloud`. One
  that is `quiet` or `missed` does neither. If `aloud` turns false while the notice shows, it chimes then.
- **Dismissing** the notice sends `reminders.done`. One that the provider lists as `answered` ends as acted on. When
  the provider withdraws its data, the notices go to the center.
- **After a restart** only those come back whose notice was still there: the ids of the others that are still due are
  in the document `reminders`, which is not in backups.
- **Changes** fail with `gone`, `past`, `no-text`, `no-room`, `no-person`, `not-allowed` or `unavailable`, or with
  `mixed-providers` as lists do. The provider's next `state.update` confirms them.
- **`timers.alarms`:** a timer is an alarm when it ends within 5 seconds of one that is coming and has its name in its
  label. It stays one while it rings. One of the same name within an hour is that alarm, snoozed.

## Entities

`EntitiesService` ([`src/services/entities.ts`](src/services/entities.ts)): `entities.call` finds
the entity in its provider's `entities` state and refuses `read` entities (`read-only`), unlisted
actions (`unsupported-action`), data naming entities or over 2 KB (`invalid-args`) and unknown
entities. A non-UI request is pending until confirmed on the device when the entity's access is
`confirm`, and always for the `lock`, `alarm_control_panel` and `cover` domains. Actions in
`pinActions` fail with `pin-required` while a settings PIN is set and locked, and a registry guard
applies the same check to `confirmation.approve` for such a request.

## Wipe mode and the settings PIN

**Wipe mode** ([`src/services/wipe.ts`](src/services/wipe.ts), design 7.3): `wipe.start` sets
`display.wipe` and holds notifications: toasts and notices are not presented and info toasts do
not time out until it ends. An alarm or an interrupt ends it, as do the countdown and `wipe.end`.
Events: `wipe.started`, `wipe.ended` (`reason`: `finished`, `timeout`, `notification`).

**Settings PIN** ([`src/services/pin.ts`](src/services/pin.ts), design 8): off by default. When
set, `settings.update`, `layout.edit` with `active: true` and `photos.configure` fail with
`pin-required` until `pin.unlock`, which lasts 5 minutes from the last protected command. A
command guard on the registry applies the gate. Only a salted PBKDF2-SHA-256 hash (210 000
iterations, WebCrypto) is stored, in the `pin` document. After 3 wrong entries each try waits 30
seconds, doubling to 15 minutes (`locked-out`). The shell resets a forgotten PIN when started
with `SKYHOLD_RESET_PIN=1`; nothing else can.

## Idle, hold and display power

[`src/services/idle.ts`](src/services/idle.ts) (design 4.7), checked every 5 seconds. Outside the
ambient view: with no widget holding, return after 2 minutes without touch. While a widget
holds: with a presence provider, return after 5 minutes with neither touch nor presence;
without one, after 30 minutes since the last touch. An automatic return keeps the replaced
widgets and offers `layout.resume` for 30 minutes, or until the layout next changes.

Display power, holding or not: `activity` lists what counts (`presence`, `touch`; default both).
The display turns off after `presenceSleepAfterMs` (5 minutes) without activity when presence
counts and a provider has fresh data, otherwise after `sleepAfterMs` (20 minutes) without touch;
null means never. It dims to `dimBrightnessPct` (30%) at `dimAfterMs`: `auto` is a minute before
it turns off (at the earliest half way), or 10 minutes when it never does. A touch or
`display.wake` always wakes a dimmed or dark display and restarts the period. With no counted
source available (presence only, and no fresh presence data) it neither dims nor turns off, and
wakes if it had. `presence.idle.offAfterMs` is the display-off period in force.
`presence.idle.wakeGuardMs` is `wakeGuardMs` (2.5 seconds; 0 for none): the renderer ignores
touches for that long after the display turns on, while the panel lights up. The shell builds
the policy from `displayPower` in `config.jsonc` and applies a saved change with
`IdleService.setPolicy`, which wakes the display and restarts the periods.

## Typing into web widgets

While a person has a text field of a page focused, the shell reports `typing` (a number that
changes each time, else null) at `widgets.webStatus.<widgetId>`, and the frame opens its keyboard.
A page's own autofocus opens nothing unless a press came just before it. A field inside another
site's frame cannot be seen, so the frame's bar also has a **Keyboard** button.

`web.type` (UI-only) takes a `widgetId` and either `text` (1 to 32 characters) or `key`
(`Backspace`, `Enter`), and only for an open page that is on screen. What is typed may be a
password: the core hands it to the shell (`core.web.onType`) and keeps it nowhere, neither in state
nor in events or logs.

## Opening an item in its provider's web app

`web.open-item` (UI-only) takes a provider item's `id` (`<instanceId>/<id>`) and the widget it is
opened `from`. The core asks the instance (`web.page`, SDK minor version 3), accepts only a page inside
the scope of one of its declarations, and opens that web widget on it in one state change, so the
start page never loads first. `plugins.instances.<id>.webPages` says whether an instance answers.

## Player queues

`media.queue-play` and `media.queue-remove` (UI-only) take a `player` and an `entry` from its queue. For
the hub player an entry is `hub/<index>/<item id>`, and both must still match. `hub.devices` tells
`media.players` providers the device ids of the hub's running cast targets.

## Media commands without a player

`media.play`, `pause`, `stop`, `seek`, `next` and `previous` without a `player`, and `media.mute`, act on
one of the hub's own sources ([`src/services/media-session.ts`](src/services/media-session.ts),
ADR-022): the first that applies of

1. what plays: a web widget with sound, a video, a cast, the hub player, then a web widget whose media
   the bridge sees playing without sound (quiet for a moment, or muted with the page's own button after
   it was heard; a muted autoplay preview that was never heard does not count);
2. for `stop`, `next` and `previous`, a video that ended or failed and was the last to play, because it
   is still on screen;
3. the source paused last. Except for a video, it takes them only for `settings.core`
   `remoteResumeMin` minutes (admin remote only, 15 to 120, default 60), and not once cleared from Now
   playing;
4. for `play`, a cast that ended, when nothing was paused since.

With none of these they fail with `nothing-playing`. `media.play` with a `kind` (`music`, `video`,
`book`, `podcast` or `radio`), for "carry on with my book", plays what was paused here of that kind,
whatever else plays and however long ago it was, unless it was cleared from Now playing. What plays
already is left alone. `media.session` shows the same source, except that
what is paused stays in it until cleared, and that a paused web widget is only at `media.web`.

The panel's buttons name what they are for, so they never reach another source and have no time limit:
`player: "hub"`, or the UI-only `video.media`, `cast.media` and `web.media`.

## Skipping and muting

`media.next` and `media.previous` (`ui`, `voice`) without a `player` play what comes after or before what
plays. "Previous" is never the start of the present one, as it may be for the button of a player.

| What plays                                            | Next and previous                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The hub player                                        | The chapter, else the item, beside the present one; around the ends with repeat all. A paused spoken item counts from where it was last heard, on any device |
| A live channel                                        | Its neighbour in the provider's list, around the ends                                                                                                        |
| An episode                                            | Its neighbour that can be played, on into the season beside it, from where it was left. Specials have no place in that order                                 |
| A cast of a provider's own queue (`media.castSource`) | That queue, for every speaker of its group. The provider gets `media.previous` with `before: true`                                                           |
| Any other cast                                        | The item that its sender queued (`cast.queued`, `cast.skip`), and nothing before                                                                             |
| A web widget                                          | Next presses its declaration's `nextKey` (ADR-050). Previous goes back in its history, if it has just come from another item                                 |

With none left they fail with `no-next` or `no-previous`, and with `cannot-skip` where the hub cannot do
it: a cast whose sender keeps its queue, a web widget without a `nextKey`, a video among the photos. What
plays then goes on. `unavailable`, or the provider's own code, says that its library did not answer or
that the item could not be started.

`media.mute` (`ui`, `voice`) turns off the sound of what plays, or turns it on again. It is not a volume
(ADR-036), and touches no alarm, notification or speaker elsewhere. A mute lasts over the next track,
chapter, episode or channel, a page's next item, and what a cast's sender plays within 30 seconds of
stopping it. It ends when:

- the sound is turned on again, or someone sets the Media volume, even to the level it has (a cast sender
  that repeats the level changes nothing);
- another source starts to play, or something else is chosen to play in its place;
- it is stopped on the hub, or its queue ends.

`muted` says so at `media.hubPlayer`, `media.video`, `media.cast` and `media.web`. A page is muted by the
shell, which follows `widgets.web`.

## Web app health

A crashed or unloadable page reports `web:<instanceId>` in the health model until it is well or
closed.

## Cast questions

`media.castPrompt` is the one open question about a cast: `authorise`, `where` or `busy`.
`cast.answer` (UI-only) takes only the answers that question offers. Unanswered, `where` uses the
default rule and the others refuse. Nothing in use is replaced without an answer.

## Web view cap

`widgets.webSuspended` lists the open web widgets without a view because of the cap. `choose` in
[`src/widgets/web.ts`](src/widgets/web.ts) has the order: playing, then open by last use, then
paused in the background. `widget.focus` brings one back.

## Audio output

`settings.audio` has the outputs, the chosen one, whether it is missing, the current master
volume and the category volumes, `volumes: { media, alarms, notifications, assistant }`, each 0 to 100
(ADR-036). A category's level is a slider position; `volumeGain` turns it into a gain on the cubic
curve the master volume uses (position³). `audio.refresh` is UI-only. `audio.volume { level, category }` sets one volume;
`category` is required (`master`, `media`, `alarms`, `notifications` or `assistant`), so nothing sets Master by
leaving it out. For `media`, `step` in place of `level` moves it up or down from where it is; not over MQTT, where a message
may arrive twice. Setting `media` ends a mute (see Skipping and muting). Its exposure is `ui`, `mqtt` and `voice`, but MQTT and voice may set `media` only (the handler
refuses the rest), voice only while the hub plays something (`nothing-playing`), and every category but `media` needs the settings PIN when one is set
(`services/pin.ts`). A cast sender sets the Media volume through `CastService`, held to the cast
cap. The output is chosen only on the admin remote (`AudioOutputService.select`, an id or null
for the platform's own; admin operations `audio.read` and `audio.select`), never by a command.
The output choice, an explicitly set master volume and the category volumes are in the
`audio-output` document, which no backup holds.

`settings.loudness` is what the renderer and the shell's volume bridge play by: each category's volume
as a gain, and less of it while a voice assistant listens or speaks
([`src/services/loudness.ts`](src/services/loudness.ts), ADR-048). Media drops by 20 dB, alarms and
notifications by 12 dB but never below 0.02 unless their own volume is lower. It drops at once, stays 700 ms
after the assistant is done, and comes back by 2.5 dB each 100 ms. With `settings.core.assistantMedia` at
`muted` (only the admin remote sets it; `lowered` is the default) media is silent instead, and plays on.
`settings.audio` does not change.

`widgets.webSound` has, per instance, the last fallback the shell's volume bridge reported for
its web widgets (`element` or `muted`), for the admin remote's instance page.

## Voice assistants

[`src/services/voice.ts`](src/services/voice.ts) (design 4.1,
[ADR-047](../../docs/adr/ADR-047-voice-through-a-plugin.md)). A plugin of kind `voice` sends
`voice.invoke` for someone who spoke. The command runs on the `voice` channel with the source
`voice:<instanceId>`, and needs both the exposure and a grant of that instance. From any other plugin it
is refused (`not-exposed`). What there is to look at also wakes the display: an app, something chosen from the
screen or a step of a recipe as soon as it shows, and a timer that was started.

Each assistant is told a [`VoiceState`](../sdk/src/voice.ts) (`voice.state`) as it starts and whenever it
changes, changes within 150 ms at once. It has only what the instance's grants need:

| Part       | With a grant for                      | What it says                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commands` | Any                                   | The commands that are open to voice and granted                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `words`    | Any                                   | Whether the panel shows what was heard and said (`settings.core.assistantWords`). While it does not, the plugin does not ask the assistant for it                                                                                                                                                                                                                                                                                                                                                                    |
| `apps`     | `widget.open`                         | What Apps offers, in its order: the configured widget's id, its type and what people may call it, its name on screen first. It also has its type's names in the hub's language and in English, or those of its declaration, unless another app shows such a name; several apps may share one. `search` when it can be opened on one, with what that `finds` to play and whether it `plays` the first of it; and `sameAs` with the id of the household's own app that shows the same, which then has the type's names |
| `lists`    | `widget.open`                         | The lists that the first Lists app shows, for its `list`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `appOpen`  | `widget.close`                        | Whether an app is open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `recipe`   | `recipe.step` or `recipe.read`        | Whether a recipe is on the screen, and whether someone cooks from it: `none`, `open` or `cooking`. Not which                                                                                                                                                                                                                                                                                                                                                                                                         |
| `results`  | `results.open`                        | What there is to choose from now, in the order shown                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `offers`   | `timer.suggestion.accept`             | The timers offered for the step on screen: `id`, `durationMs`, and the recipe's name                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `endsWait` | Any                                   | The hub has a voice satellite of its own, and ends a wait after a reply that nobody uses (see The hub's own voice satellite)                                                                                                                                                                                                                                                                                                                                                                                         |
| `media`    | A `media.*` command or `audio.volume` | Whether the hub plays something, whether something is paused that `media.play` could carry on with, and whether it is muted                                                                                                                                                                                                                                                                                                                                                                                          |
| `sounding` | `timer.dismiss` or `notify.silence`   | The timers that ring, by id, and whether an alarm notification or a chime sounds                                                                                                                                                                                                                                                                                                                                                                                                                                     |

It says neither which app is open nor what plays. The host gives the core the names of widget types
(`CoreOptions.widgetTypeNames`), because they are in the UI's locale files: the name on screen, then those under
`widgets.alsoCalled`, which people use and the panel does not show.

[`src/services/assistant.ts`](src/services/assistant.ts) has what the panel shows of the assistant and what
the hub makes way for, `presence.assistant`:

- **Who answers and what they do** come from the capability `assistant.presence`. A state that lasts too long is
  taken for `idle`, since what would have ended it may be lost: 30 seconds of listening, a minute of thinking,
  5 minutes of speaking.
- **What was heard and said** comes from the plugin apart (`voice.words`), each as soon as it is known. It stays
  until 5 seconds after the assistant is idle again, and at least long enough to be read: 3 seconds and 60 ms for
  each character, up to 30 seconds. With nothing said, it goes after 10 seconds. It goes at once when the plugin
  takes it back, stops or loses its assistant, and when the administrator switches the words off.
- **It is in this state and nowhere else:** in no event, log or saved document, and not mirrored over MQTT.
- **The sound** of every category is lowered while the assistant is not idle, an alarm's for 30 seconds at most.
- **The hub's own satellite** is a second source. What it does comes first, since it is told of it sooner; what a
  plugin says of the same exchange adds who answers, and is not shown twice.

### The hub's own voice satellite

[`src/services/satellite.ts`](src/services/satellite.ts)
([ADR-048](../../docs/adr/ADR-048-voice-satellite-on-the-hub.md)). The shell runs it
([`apps/shell/src/satellite`](../../apps/shell/src/satellite/)) and says here what it does: `attach` gives the core
what it may ask of the satellite, and `tell` a `SatelliteReport` at every change. It needs no plugin.

- **The microphone** that was switched off on the panel stays off until it is switched on there, also after a
  restart and whatever Home Assistant says. The shell then ends the process that passes on what the hub hears.
- **A wait after a reply** ends when nobody has begun to speak: after 5 seconds, or as long as the assistant's plugin
  says (`voice.wait`), and at once while the hub plays something. A question, which a plugin sends no
  `voice.wait` for, gets 10 seconds, also while the hub plays. It never ends while someone speaks, or when the hub cannot tell.
- **A timer that both have** is heard from the hub only. Ending it in one place ends it in the other, and "stop" said to
  the satellite dismisses the hub's finished timers.
- **Its voice** has a volume of its own, `assistant` in `settings.audio`, and is never lowered.

Its settings (the microphone, echo cancellation, and whether it is off) are in the document `satellite`, which is not
in backups: they belong to this computer.

## Setup and mounting

`settings.core.setupDone` is false only on a hub with nothing ever saved, when the host asks for
setup (`offerSetup`), until the panel sets it. `settings.core.mounting` is the recorded
`topEdgeCm` and `activeHeightCm`, or null for the defaults; `layout.mounting` is what is in effect. A
change that stops a layout fitting fails with `needs-scrolling` or `layout-does-not-fit`, as for
reach zones (a layout that already does not fit blocks nothing); sending today's zones with it as
`custom` is always accepted. Custom zones carry the `canvasHeightPx` they were set on and scale to
another canvas height.

## Safe mode and watchdog

`health.safeMode` says whether the hub started without plugins; `system.leave-safe-mode`
(UI-only) restarts it normally. [`src/services/watchdog.ts`](src/services/watchdog.ts) measures
event-loop lag with a monotonic clock. Each "held up" warning carries `cpuMs` when the platform
gives the process's CPU time (`CoreOptions.cpuMs`), and `gcMs` when it gives the time spent in
garbage collection (`CoreOptions.gcMs`), however short each pause. [`src/services/busy.ts`](src/services/busy.ts)
keeps synchronous work of 20 ms or more (event and state listeners, the part of a command handler
before it first awaits, plugin messages with their size) and counts every plugin message,
and at Debug the log lists what ran during each stall and how many messages each plugin sent. `settings.core` `logLevel` (admin remote only, default `warn`) is the least
severe level the `LogBuffer` keeps.

## Media and interrupts

[`src/services/media-interrupts.ts`](src/services/media-interrupts.ts) is how every hub source
pauses for an interrupt, following `interruptPolicy`. A downgraded interrupt no longer counts, so
dismissing its notice resumes nothing. An interrupt with the key of a downgraded one ends that one
as `replaced` (unattended) and alerts again.

## MQTT bridge

[`src/mqtt/bridge.ts`](src/mqtt/bridge.ts) implements the design 6 topics under
`skyhold/<instanceId>/` (or another `baseTopic`): `status` (retained, with a last will of `offline`), `state/<path>`
for the mirrored allowlist (default `display` and `settings.core.locale`), `timers/<timerId>`
(retained; an empty payload removes one), `event/<type>` for `widget.opened`, `widget.closed`,
`layout.applied`, `timer.started`, `timer.finished`, `notification.raised`, `notification.ended`,
`display.woke` and `display.slept`, and the
`cmd/<commandId>` and `notify` ingress topics. Every request goes through the registry as the
`mqtt` channel. Replies go to the MQTT 5 response topic with the request's correlation data,
and a pending request's final result follows when it is approved or rejected on the device.

Limits: 16 KB per payload and 20 requests per 10 seconds. Response topics may not contain
wildcards or point into `skyhold/`, `homeassistant/`, the configured base topic or discovery
prefix, or `$` topics; the hub's own `<base>/<id>/reply/...` is allowed. Requests under
`from/<client>/` have the source `mqtt:<client>`
([ADR-018](../../docs/adr/ADR-018-mqtt-client-identity.md)); others have `mqtt` and match no
allowlist entry. `stop(next)` clears the retained messages that the next connection's topics do
not replace. `@skyhold/core/mqtt` connects the bridge with mqtt.js.
**Home Assistant discovery** ([`src/mqtt/discovery.ts`](src/mqtt/discovery.ts)) publishes one
retained device config at `<prefix>/device/skyhold_<id>/config` (prefix `homeassistant` by
default), using device-based
discovery, and republishes it when Home Assistant sends its `online` birth message. Entities:
Active timers, Active widget and Now playing sensors, a Volume number, a Display switch, Wake and Dismiss notification
buttons, and a Notify entity (plain notices). Their state comes from the retained summary at
`skyhold/<id>/ha/state`. Switches and buttons publish plain payloads to adapter topics,
`skyhold/<id>/ha/<entity>/<action>`, which map onto `display.wake`, `display.sleep` and
`notify.dismiss`, all already exposed to MQTT, through the same registry checks and rate limit.
Volume is the hub's Media volume (ADR-036), always known; setting it maps to `audio.volume` with
`category: "media"`. The summary is published only when it changes.

## Persistence

`DocumentStore` (ADR-009) with SQLite and in-memory implementations. The core keeps three
versioned documents: `settings` and `widgets` (templates, current layout, widget instances, so
resume survives a restart, and the administrator's default layouts), written with a 500 ms debounce, and `timers`, written at once. A newer-version document is not
loaded and never overwritten, and a load failure is reported in `health` instead of stopping the
core.

## Bridge

See [ADR-016](../../docs/adr/ADR-016-renderer-core-bridge.md) and
[`src/bridge/protocol.ts`](src/bridge/protocol.ts).

The client also sends `query` (capability, query name, parameters, and the `widgetId` it is made
for) and receives `queryResult` (`ok` with `result`, or an `error` with a `code`). Queries are
served to the `ui` channel only. The renderer's widget host adds the widget id
(`useCapabilityQuery`); widget code does not choose it (ADR-029).

## Untrusted plugin data

Plugin data is untrusted input ([ADR-041](../../docs/adr/ADR-041-plugin-data-is-untrusted.md)).
`state.update` with `null` as its data withdraws the capability: what the instance had of it is forgotten, as if it had
never sent any (SDK minor version 11). Any other `state.update` data goes through `acceptCapabilityData` (`@skyhold/sdk`), which projects it
through the capability's spec in `CAPABILITY_SPECS`; query results, after the size limit, through
the definition's `resultSpecs`. The spec is the only validator. Projection
([`project.ts`](../sdk/src/project.ts) in the SDK) checks every value (types, formats, number
ranges with `num`, `count` and `exactly`, list bounds with `list`, patterns with `matching`, and
cross-field rules with `refine`), keeps only the fields the spec names, and normalises each string
by its declared format. A required field that is missing, or `null` where its type has none, is
refused.

Checked formats are never altered. Any value that fails its check (a checked string that is too
long or holds a control character, a number out of range, a list over its bound) is dropped when
its field is optional (`opt(…)` in the spec, for every `?` field of the
interface), with everything inside it, and logged as "Dropped invalid optional capability fields"
or "… query result fields" with the paths, never the values. A required one refuses the update
or result.

| Format          | Used for                                    | Check                                                         |
| --------------- | ------------------------------------------- | ------------------------------------------------------------- |
| `id`            | Opaque ids                                  | Not empty, at most 500                                        |
| `cursor`        | Paging tokens                               | Not empty, at most 500                                        |
| `ref`           | Media refs (ADR-019)                        | `MediaRef` pattern                                            |
| `verbatim`      | Names sent back as filters (genres, places) | At most 500                                                   |
| `instant`       | Times (`updatedAt`, starts and ends)        | ISO 8601 date-time with `Z` or an offset (`Temporal.Instant`) |
| `dateTime`      | A photo's `takenAt`                         | ISO 8601 date-time, offset optional                           |
| `date`          | Meal plan dates                             | `2026-11-23` (`Temporal.PlainDate`)                           |
| `dateOrInstant` | Calendar event bounds, forecast times       | A `date` or an `instant`                                      |
| `yearMonth`     | The photo timeline                          | `2026-11`                                                     |
| `colour`        | Transit line colours                        | `#rrggbb`                                                     |
| `language`      | Audio and subtitle tracks                   | A BCP 47 tag (`en-GB`, `eng`)                                 |
| `timeZone`      | A photo's time zone                         | A name `Intl` accepts                                         |
| `oneOf(…)`      | Every enum field                            | One of the field's own values, checked against its type       |

Display text is normalised and cut, never refused:

| Format     | Used for                             | Treatment                                                          |
| ---------- | ------------------------------------ | ------------------------------------------------------------------ |
| `text`     | Names, titles, labels                | NFC, one line, control characters removed, cut at its bound (1000) |
| `lines`    | Descriptions, details, notes         | As `text`, keeping line breaks and tabs (20 000)                   |
| `markdown` | Recipe steps, notes and descriptions | As `lines`; the consumer parses it, reducing any HTML to text      |

### Health reasons

A plugin reports why it is degraded or down through `ctx.health(status, why)` (ADR-043). `why`
is one of:

- `hubReasons.…` from the SDK: the reasons most plugins share (unavailable, reconnecting, a
  rejected or missing key or token, an unsupported version, unusable settings). The hub
  translates them (`problems.service.*`).
- `healthReason(key, text, params)`: the plugin's own. It is shown as
  `plugins.<pluginId>.health.<key>`, using the plugin's `health.<key>` from
  `locales/<tag>/plugin.json` for a locale it ships, and `text` everywhere else.
- A list of up to four of these, shown a line each.
- A raised error: its message is the text. A `PluginError` given a reason shows that reason.
- English text alone, which is shown as it is.

**What is out of date.** All data of a plugin that is `degraded` or `down` is marked `stale`: the panel shows
its age, and does not let it be changed. When only a part of the service fails, the last argument of
`ctx.health` names the capabilities that are affected, such as `["calendar.events"]`, and the rest stays as
it is. An empty list is for a warning about what still works, such as a token that expires soon. New data for
a capability is current again. A note that only the administrator can act on goes with `ok` and `"admin"`.

Every reason carries its English `text`, which the hub logs and shows when nothing better is
known. Keys, params (up to 8, strings cut to 200 characters) and text are checked as untrusted
input. A reason that does not pass is dropped, and the English is shown instead.

The hub's own health text is in `locales/<bcp47>/problems.json`. The log reads the shipped
`en-GB` file. A language pack is kept apart from the shipped files and laid over them for display
only, so it never changes what is logged. Every locale has the same keys and placeholders, and
tests check this.

A refused update leaves the last good data in place, marked `stale`, and is logged as "Rejected
capability data". The instance's health item (`plugin:<instanceId>`) is then `degraded` on the
panel, with a reason naming the capability, until that capability's next update is accepted; the
plugin's own `ok` health does not clear it (`CapabilityStore.refusedCapabilities`). A refused
result is `invalid-result`. Specs are typed against the SDK interfaces, so a field
without a spec does not compile. Health reasons, log messages, timer suggestion labels and probe
and lookup text are normalised as `text` too; lookup ids as `id`.

## Capability queries and media

`QueryService` ([`src/plugins/queries.ts`](src/plugins/queries.ts),
[ADR-020](../../docs/adr/ADR-020-capability-queries.md)) checks a query against the capability's
definition in `CAPABILITY_QUERIES` (`@skyhold/sdk`), routes it to the provider consumers see
(or another running instance that declared the query in `hello`), and size-limits the result,
then checks and projects it through its spec. Every id and cursor consumers see, in state and results, is `<instanceId>/<id>`; the
service strips the prefix from ids in parameters and routes the query to that instance, and
refuses unprefixed ids or ids from two instances. Limits: 10 s, 4 in flight per instance, 4 MiB
of JSON. Error codes: `unknown-query`,
`invalid-params`, `no-provider`, `unavailable`, `timeout`, `provider-error`, `invalid-result`,
`too-large`, `not-allowed`, `cancelled` (the consumer went away while the query was queued). A
`provider-error` may carry the plugin's own code as `reason` (a `PluginError` code such as
`tuners-busy`), so a widget can explain it. While the core itself makes a search (a query that ends in `.search`),
a widget that asks the same gets the same answer, so the provider is asked once.

**Commands routed to plugins** (`PluginHost.command`): the core sends `command.invoke` to an
instance that declared the command in `hello` (`commands`), with a 10 s timeout. `ListsService`
([`src/services/lists.ts`](src/services/lists.ts), [ADR-023](../../docs/adr/ADR-023-list-commands.md))
uses it for the `lists.*` commands: it checks that the list and item exist in that provider's
last state and that the list is not `readOnly`, strips the instance prefix, and maps failures to
`unknown-list`, `unknown-item`, `mixed-providers`, `invalid-text`, `read-only`, `unavailable`, or
the provider's own code (a `PluginError` code) or `provider-error`. The core changes nothing in
its stored lists; the provider's next `state.update` confirms the change.

**Manifest** (ADR-035): an instance's configuration carries its plugin's validated manifest
(`PluginManifest`, `@skyhold/sdk`) and package.json `version`, which the shell always passes.
When it does, a `hello` whose claims are not within it (`helloProblems`), or that reports another
version, refuses the instance: it is `down` with the reason, is
not restarted, and nothing it sent is applied. `plugin.restart` tries again.

**Kinds** (design 5.1): the core acts on `cast-target` and `voice` in `hello.kinds`. `hello` and `probe`
carry `hubId`, the hub's instance id, for a service that keeps something for each hub.

**Network** (ADR-035): with the manifest, `hello` and each one-shot request (`probe`, `lookup`,
`signIn`) carry `network`, the instance's declaration resolved against the settings it uses
(`resolveNetwork`), which the SDK's checked helpers hold the plugin to.

**Memory** (ADR-035): `processes()` lists running instances' process ids (from the
connection's `pid`), and `overMemory(instanceId, reason)` restarts one through backoff and the
circuit breaker, as a crash would. The shell decides when (`plugin-memory.ts`).

**Grants** (design 5.1): an instance's `grants` list the core commands it may request; the shell
passes only those its manifest's `commandRequests` list. A `notify.raise` grant is limited by
urgency: `notify.raise` allows `info` and `notice`, and `notify.raise:alarm` or
`notify.raise:interrupt` also allows that urgency (design 4.1). `media:unbounded` allows unbounded
media responses (ADR-019).

**Plugin commands** (ADR-011): an instance's `hello` may declare `commandDecls`. Each
`plugin.<pluginId>.<name>` (for that instance's plugin id only) is registered once, UI-only,
with a required `instanceId` added to its argument schema; a declaration outside the plugin's
namespace or with an unsupported schema is ignored with a warning. The handler routes to the
named instance, which must be of that plugin (`unknown-instance`), and maps failures as above.

**Web widgets** (`WebWidgetService`, [`src/widgets/web.ts`](src/widgets/web.ts),
[ADR-033](../../docs/adr/ADR-033-web-widget-views.md)): an instance's `hello` may declare
`webWidgets`; each well-formed one (a `domain` or `locked` scope containing its start URL) becomes
a launchable type `web-<instanceId>-<key>` with the plugin's name, kept until the instance is
removed. For each open one the core publishes `widgets.web`; the shell makes the view and calls
`core.web.report(widgetId, patch)`. A reported page becomes the resume snapshot (`{ url }`), with
the seconds played as the declaration's `position` parameter on its listed paths (rewritten when
they move by 10 s or more); the widget holds while its media plays, audible or muted, or while
open when declared. `widgets.web` also carries the declaration's `zoom` (applied on top of the
frame's) and `maxVideoHeight` (the shell's resolution cap, ADR-010). A web widget
that becomes audible pauses the other hub sources and they pause it, the doorbell pauses and
resumes it. Pausing, seeking and skipping are `control` actions for the shell. It pauses and seeks through
its media bridge; a page it cannot pause is muted, and one without the bridge cannot seek. To go on, it
presses the declaration's `nextKey`: a letter, with `Shift+` where the page needs it, that is the page's
own key for its next item. It leaves a text field first, so the letter is never typed. `nextKey` needs
`media: true` and does nothing on a mobile site. `names` has what else people call the app by voice, and `search`
how its site is searched (see Searching a web page).

**Clearing site data** (`core.web.startOver(instanceId)`, ADR-031): after the shell
empties an instance's partition, its open web widgets start over at their start page and kept
ones forget their resume snapshot.

**Declarative plugins** ([`src/plugins/declarative.ts`](src/plugins/declarative.ts), ADR-033): a plugin that is only web widgets has no process. `declarativeConnection` answers
`hello` (no capabilities, the instance's one declaration), `heartbeat` and `shutdown` from its
manifest and refuses everything else. The `declaration` setting picks the declaration (default:
the first). `name`, `icon`, `zoom` and `extraOrigins` (widening a `locked` scope) override it, and
`mobileSite` uses the page's mobile site where the declaration offers one (ADR-033). An instance with a `name` of its
own keeps the declaration's among its `names`: "Sam's YouTube" is still "YouTube". A
declaration other than the one the host recorded for the instance (`createdAs`) refuses `hello`.

**Sign-in** (`PluginHost.signIn`, ADR-031): like `probe`, a short-lived process gets
one `signIn` request without `hello`; the answer is checked for shape (credentials names and sizes,
a code and state for Quick Connect) before the shell stores anything.

**Spoken word on the hub player** (`HubPlayerService`, ADR-030): an item from an
instance that provides `spoken.library` is described with `spoken.item`, played from a listening
session opened with `spoken.play`, and reported with `spoken.progress` (on start, pause, seek, stop
and end, and every 15 s while playing) instead of `media.progress`. Playing on after a pause or a
restart asks `spoken.resume` first, so listening elsewhere since is carried on from; `spoken.progress`
answers with the position the provider now holds (`syncedSec`), saved with the item. The session's tracks play as
one item in book time. `media.enqueue` with `player: "hub"` takes an optional `startSec` (where to
start; without it a spoken item starts at its provider's place), and `media.seek` accepts up to
seven days.

**Native video** (`VideoService`, [`src/services/video.ts`](src/services/video.ts)): `video.play`
asks the widget's `video.library` or `tv.live` provider for a stream (`video.playback` or
`tv.playback`, through the widget's source mapping) and publishes it at `media.video`. A ranged
stream seeks in the element; a restart stream is asked for again at the new position; a live
stream cannot seek, and pausing it drops the stream so the provider frees its tuner. It is a hub
source (ADR-022): it pauses the hub player and a cast and they pause it, and the doorbell pauses and
resumes it. [`src/services/video-beside.ts`](src/services/video-beside.ts) finds the channel or episode
after and before it. Closing or minimising its widget stops it. Providers that declare `progress` receive `media.progress` for it on start, every
10 s, on pause and on stop.

`MediaService` ([`src/plugins/media.ts`](src/plugins/media.ts),
[ADR-019](../../docs/adr/ADR-019-plugin-media-path.md)) turns provider media refs, in capability
state and query results, into URLs `/_media/<instanceId>/<ref>` (or under `mediaBaseUrl`), and
answers `fetch` for them over the instance's media port. Only refs it has issued are served (the
latest 50 000 per instance). The issued set is kept in memory only, so after a restart the hub player
issues the artwork URLs in its saved queue again (`MediaService.reissue`); nothing a consumer
supplies is issued that way. Statuses: `404` unknown ref, `405` other methods, `503` instance not
running, `504` no answer in 15 s, `502` provider failure or an invalid or oversized response,
`206` for byte ranges.
