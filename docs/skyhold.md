# Skyhold — Design Document

## Authority

This document is the canonical product and implementation design. Accepted ADRs remain binding
where they add detail; in a conflict, update or supersede the ADR explicitly. Where this document
leaves a choice unresolved, record it in an ADR or [the open questions](#15-open-questions) rather
than silently choosing a competing design.

Wireframes in [`wireframes/`](wireframes/) and renders in [`renders/`](renders/) illustrate this
document. Where an image and this document differ, this document wins.

What is built and what still needs verifying on hardware is in [the status page](status.md).

## Glossary

| Term                   | Meaning                                                                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v1, v2, vx             | Release scopes (section 12). Voice and the avatar belong to no release: they may ship in any, and hold up none. vx is unscheduled future work; do not build it in v1.                                                                     |
| Hub instance           | One Skyhold installation driving one display. Identified on MQTT by its instance id (default: hostname).                                                                                                                                  |
| Plugin                 | A package that runs outside the core, behind the versioned SDK boundary, and provides capabilities, commands, media or web widget declarations (section 5).                                                                               |
| Plugin instance        | One configured use of a plugin: plugin plus account plus settings (section 5.2). Isolated and supervised individually.                                                                                                                    |
| Restricted instance    | A plugin instance the host configuration marks as limited, for example for children. Never a default source; reached only through a source mapping that names it ([ADR-029](adr/ADR-029-configured-widgets-and-source-mapping.md)).       |
| Capability             | A typed, versioned, provider-neutral data contract that widgets consume and plugins provide (section 5.3).                                                                                                                                |
| Provider               | A plugin instance that provides a capability.                                                                                                                                                                                             |
| Capability query       | An on-demand request for provider data (a page, an item, a search, a stream), routed and checked by the core ([ADR-020](adr/ADR-020-capability-queries.md)).                                                                              |
| Widget type            | A kind of widget in the core catalog (for example Music or Recipe): its tier, the capabilities it requires or can use, and its resume window (section 4.2).                                                                               |
| Configured widget      | A widget type set up for use, with a name, an icon and a source mapping. The dock and **Apps** show configured widgets as apps; each launchable type has a default one ([ADR-029](adr/ADR-029-configured-widgets-and-source-mapping.md)). |
| Source mapping         | For each capability a configured widget uses: the core default, a preference list of plugin instances, or all instances for capabilities shown together. It never falls back outside the instances it lists (ADR-029).                    |
| Widget instance        | One running widget, opened from a configured widget and placed in the layout in its own widget frame. Kept for its resume window when minimised or replaced (section 4.2).                                                                |
| Element                | A widget owned by the layout, such as the clock or Now playing, rather than opened by a person. Replaced rather than kept ([ADR-024](adr/ADR-024-configurable-ambient-layout.md)).                                                        |
| Resume window          | How long a minimised or replaced widget instance is kept, with a small snapshot, so opening it again carries on where it left off (section 4.2).                                                                                          |
| T1, T2, T3             | Widget implementation tiers: native Vue, sandboxed iframe plugin UI (future), and web view (section 4.2).                                                                                                                                 |
| Web widget declaration | A plugin's description of a T3 web widget: its address, navigation scope, sign-in partition and options such as the media bridge ([ADR-010](adr/ADR-010-web-widget-content-policy.md)).                                                   |
| Dock                   | The bar of pinned apps, open widgets and controls such as **Apps**, **Timer** and the **Resume** chip (section 4.3).                                                                                                                      |
| Channel                | The origin of a command request: `ui`, `mqtt`, `voice` or `plugin`. A command's `exposure` lists the channels allowed to request it.                                                                                                      |
| Local confirmation     | Explicit approval through the on-device UI of a pending non-UI command request (section 4.1).                                                                                                                                             |
| Media session          | What the hub itself is playing, from a widget, a cast or the hub player, as one state the dock, Now playing and MQTT use (section 4.6).                                                                                                   |
| Audible source         | A media source on the hub playing with sound. At most one at a time; a new one pauses the previous ([ADR-022](adr/ADR-022-one-audible-source-and-web-media-bridge.md)).                                                                   |
| Hub player             | The core's queue of audio the hub plays from a library it browses, played by one audio element outside every widget ([ADR-030](adr/ADR-030-hub-audio-player.md)).                                                                         |
| Player                 | A speaker or group elsewhere in the house that a `media.players` provider controls. Not the hub's media session ([ADR-021](adr/ADR-021-media-players-and-commands.md)).                                                                   |
| Now playing            | The dock and ambient element showing and controlling current playback: the hub's own, or a room player's ([ADR-021](adr/ADR-021-media-players-and-commands.md#now-playing-d4)).                                                           |
| Cast target            | A plugin kind that lets other devices play media on the hub, such as the DLNA renderer. It feeds the media session rather than providing a capability (section 4.6).                                                                      |
| Media path             | The only route for plugin images, audio, video and text tracks to reach the renderer, as `/_media/` URLs the core serves ([ADR-019](adr/ADR-019-plugin-media-path.md)).                                                                   |
| Media ref              | An opaque handle a plugin issues for one media response; the core turns it into a media path URL. Provider URLs and credentials never reach the renderer (ADR-019).                                                                       |
| Unbounded response     | A media path response with no size and no byte ranges, for live streams and on-the-fly transcodes; it cannot be seeked by the player (ADR-019).                                                                                           |
| Text track             | Timed text for audio or video (subtitles, captions, descriptions, chapters), served as WebVTT through the media path (ADR-019).                                                                                                           |
| Interrupt              | The most urgent notification level, such as the doorbell: an overlay above everything that pauses media per policy and resumes it on dismiss (section 4.4).                                                                               |
| Wipe mode              | A temporary overlay that ignores touch input so the screen can be cleaned (section 7.3).                                                                                                                                                  |
| Ambient view           | The default, glanceable home layout the display shows and returns to when idle (section 8.1).                                                                                                                                             |
| Band                   | A full-width horizontal strip of the layout. Widgets occupy a band, or a slot within one; they do not float or overlap (section 4.2).                                                                                                     |
| Reach zone             | A vertical region of the panel defined by who can reach it from the floor: stretch, adult or shared (section 8).                                                                                                                          |
| Hold                   | A widget's declaration that it is in active use, which keeps the display from returning to the ambient view (section 4.7).                                                                                                                |
| Settings PIN           | An optional numeric code that gates settings, layout editing and protected confirmations. It is a gate, not a profile (section 8).                                                                                                        |

## 1. Purpose and scope

Skyhold is a touch-first, glanceable home dashboard for a large shared display. The reference
hardware is a 55-inch 4K interactive panel (Dell C5522QT: 20-point touch, two-sided pen, built-in
speakers) mounted in portrait orientation in a kitchen, driven by a Raspberry Pi 5 or an x86
laptop. Each instance drives exactly one display, of any size and shape, in portrait or landscape
(section 7.1). It shows calendar, drawing, photos, weather, timers,
media and more, and is controllable by touch, MQTT and, with an assistant's plugin, voice.

### Goals

- Clean, simple, glanceable, with the minimum number of taps. Usable by kids and adults, often at the same time.
- A data-source-agnostic core: all externally sourced data arrives through plugins, the first being Home Assistant. The core may generate and own application data such as timers and notifications.
- Local-first operation: the core requires no Skyhold-hosted or other cloud service. Plugins may use local services or public APIs; a particular plugin may depend on its provider being reachable.
- No user profiles. Everyone gets the same experience; a plugin instance is bound to a login (account), never to a person.
- Scriptable through MQTT: commands exposed to MQTT can be invoked remotely. Direct drawing and commands restricted to the UI are not remotely executable.
- Fails soft: a broken plugin, widget or web page never takes down the rest.
- Runs on modest hardware. Raspberry Pi 5 and amd64 laptops are the v1 reference targets; Raspberry Pi 4 is a best-effort candidate, not a v1 support or acceptance target. Adapts to other screen sizes later and is localisable from day one (en-GB default).

**Non-goals for now:** a hosted backend (each display is a standalone instance and shares only what MQTT exposes), user profiles, and handwriting recognition.

## 2. Decisions at a glance

| Area            | Decision                                                                                                                                                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell           | Electron on Chromium 144 or newer (native Wayland), run in a sway kiosk session on Linux; windowed on a dev desktop ([ADR-003](adr/ADR-003-electron-host-platform.md), [ADR-027](adr/ADR-027-sway-kiosk-compositor.md))                         |
| UI              | Vue 3, TypeScript, Vite. No Nuxt, no router. In-house components on CSS design tokens. No Vuetify ([ADR-006](adr/ADR-006-vue-vite-renderer.md))                                                                                                 |
| Layout          | Full-width bands placed in reach zones, locked except in an explicit edit mode; no floating windows ([ADR-015](adr/ADR-015-band-layout-and-reach-zones.md))                                                                                     |
| Split           | Headless core package. The Vue UI and the MQTT bridge are peer clients of it                                                                                                                                                                    |
| Commands        | Every action except direct drawing is a command in one registry, scoped per channel ([ADR-004](adr/ADR-004-command-based-interaction-model.md)); admin remote operations are a separate API outside it ([ADR-031](adr/ADR-031-admin-remote.md)) |
| Plugins         | Every plugin is isolated behind the SDK boundary ([ADR-002](adr/ADR-002-plugin-isolation-boundary.md)); one utility process per datasource instance ([ADR-012](adr/ADR-012-plugin-hosting.md))                                                  |
| Plugin commands | Namespaced `plugin.<pluginId>.<name>`, UI-only until a user enables more channels per instance ([ADR-011](adr/ADR-011-plugin-registered-commands.md))                                                                                           |
| Web widgets     | Locked to their intent by a navigation scope, private by default; ad and tracker blocking is v2 ([ADR-010](adr/ADR-010-web-widget-content-policy.md))                                                                                           |
| Persistence     | SQLite through `better-sqlite3`, holding versioned JSON documents with migrations; move to `node:sqlite` once Electron bundles Node.js 26 or later ([ADR-009](adr/ADR-009-local-persistence.md))                                                |
| Credentials     | Encrypted store; key wrapped by a systemd credential on appliances or a real keyring on desktops; acknowledged plaintext as a last resort; backups re-encrypt under a passphrase ([ADR-014](adr/ADR-014-credential-storage.md))                 |
| Testing         | Vitest for most behaviour, a thin Playwright Electron smoke suite, hardware checklists; CI portable between GitHub and Forgejo ([ADR-013](adr/ADR-013-testing-and-ci.md))                                                                       |
| HA              | Home Assistant plugin uses the WebSocket API as its primary transport ([ADR-001](adr/ADR-001-home-assistant-websocket.md))                                                                                                                      |
| Dates           | Temporal and Intl. No luxon ([ADR-007](adr/ADR-007-temporal-and-intl.md))                                                                                                                                                                       |
| MQTT            | v1 connects as a client to an external MQTT 5 broker; Home Assistant Mosquitto is the default setup target. No bundled broker in v1 ([ADR-005](adr/ADR-005-mqtt-broker-topology.md)).                                                           |
| Casting         | In-house DLNA/UPnP MediaRenderer plugin ([ADR-008](adr/ADR-008-dlna-cast-target.md))                                                                                                                                                            |
| Whiteboard      | The native Draw app in v1; locally hosted Excalidraw on a separate server in a web widget, and annotate-anywhere, are vx                                                                                                                        |
| Voice           | In any release, without holding up v1, through an external voice assistant ([Seneschal](plugins/seneschal.md) first); the core stays voice-agnostic and voice reaches it only as the `voice` channel                                            |
| Licence         | AGPL-3.0-or-later ([LICENSE](../LICENSE)); the plugin SDK is Apache-2.0. Every dependency and asset is recorded in a register with its licence                                                                                                  |

## 3. Architecture

### 3.1 Layers

```text
sway (Wayland kiosk) -> Electron shell (main process)
  |- Core (headless TypeScript, no Electron imports)
  |     state tree, command registry, event bus, services, MQTT bridge
  |- Renderer view: Vue UI (dock, layout engine, widget frames, keyboards, settings)
  |- Widget views: one WebContentsView per web widget, own session partition,
  |               hidden where a renderer overlay covers it (ADR-033)
  |- Plugin host: one utility process per plugin instance (ADR-012)
  |- Admin remote server: utility process, LAN only (ADR-031)
  |- Platform adapter -> skyhold-system (small privileged helper, Unix socket)
MQTT bridge <-> external broker
```

### 3.2 Principles

1. **Commands are channel-scoped.** Actions other than direct drawing are represented by commands. Touch, MQTT and voice invoke the same registry, but a channel may invoke only commands whose `exposure` includes it.
2. **One state tree.** The core owns state; clients subscribe to paths. The UI holds no authoritative state.
3. **Portable core.** `packages/core` imports nothing from Electron, so it can move into a utility process or run headless in tests.
4. **Narrow plugin boundary.** Every plugin instance is isolated from the core and other plugins; all communication crosses the versioned SDK boundary.
5. **Soft failure everywhere.** Every boundary (widget, plugin, view, adapter) has a supervisor and a degraded state the UI can render.
6. **Build the small, depend on the hard.** In-house for layout, keyboard, notifications, timers and DLNA. Libraries only where correctness is hard (MQTT, Home Assistant websocket).

### 3.3 Repository layout (pnpm workspace)

```text
packages/core      state, commands, events, timers, notifications, media session, MQTT bridge
packages/sdk       plugin protocol, manifest types, capability schemas, token CSS, test harness
packages/ui-kit    Vue primitives and design tokens
apps/shell         Electron main, preload, plugin host, view and overlay management, platform adapters
apps/ui            Vue renderer: dock, layout engine, widget frames, keyboards, settings, wizard
apps/admin         admin remote GUI (Vue), served by the shell's admin server
apps/system        skyhold-system helper (Linux)
plugins/*          one package per plugin
packaging/         Debian package scripts and host configuration
docs/              this document, ADRs, architecture and plugin documents, spike results
```

Contracts live with the package that owns them (for example capability schemas in
`packages/sdk`, the MQTT topic and payload contract in `packages/core`); architecture documents
in `docs/` link to them rather than copying them.

The renderer talks to the core over a typed IPC bridge (contextBridge plus MessagePort). Its contract has the same shape as the MQTT contract: subscribe to state paths, invoke commands, receive events.

## 4. Core services

### 4.1 State and commands

State tree roots: `display`, `layout`, `widgets`, `plugins`, `timers`, `notifications`, `media`, `presence`, `settings`, `health`.

```ts
interface CommandDef<A = unknown, R = unknown> {
	commandId: string; // 'widget.open'
	args: JsonSchema; // validated at every edge
	exposure: Array<"ui" | "mqtt" | "voice" | "plugin">; // who may call it
	requiresLocalConfirmation?:
		boolean | ((args: A, ctx: CallContext) => boolean);
	handler(args: A, ctx: CallContext): Promise<R>;
}
```

Initial commands: `widget.open|close|move|resize|focus|fullscreen`, `layout.apply|edit`, `media.play|pause|seek|volume|stop|next|previous|mute|enqueue|shuffle|repeat`, `audio.refresh|volume`, `timer.start|pause|resume|extend|cancel|dismiss`, `timer.suggestion.accept`, `recipe.step|read`, `results.open`, `notify.raise|dismiss|silence`, `display.wake|sleep|brightness`, `entities.call`, `photos.next|previous|pause|resume|show|restore`, `lists.add|check|uncheck|remove`, `plugin.restart`, `wipe.start`. Direct drawing is deliberately not a command.

`exposure` controls which channels may request a command. Plugin requests use the SDK and must
pass both the command's `plugin` exposure and the instance's `grants` (section 5.1); a plugin
cannot bypass the command registry. A `timers.suggest` SDK request is a suggestion, not a command:
the UI offers to start the timer, and only a person accepts (`timer.suggestion.accept`), with a tap or by
voice.

v1 exposure policy (changes need the maintainer's approval; `packages/core/test/registry.test.ts`
enforces it):

| Commands or operation                                                                              | Default exposure       | Additional policy                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `widget.open`, `widget.close`                                                                      | `ui`, `mqtt`, `voice`  | By voice: an app that **Apps** offers, never in the place of one that holds the view (section 4.2). Opening one on a search or on a list: not over MQTT. Playing what a search finds, in a web app: by voice only                                                     |
| `widget.focus`, `widget.fullscreen`                                                                | `ui`, `mqtt`           |                                                                                                                                                                                                                                                                       |
| `widget.move`, `widget.resize`                                                                     | `ui`                   | UI-only                                                                                                                                                                                                                                                               |
| `layout.apply`                                                                                     | `ui`, `mqtt`, `voice`  | By voice: the ambient layout only                                                                                                                                                                                                                                     |
| `media.play`, `media.pause`, `media.stop`                                                          | `ui`, `mqtt`, `voice`  | With a `player` argument (a `media.players` speaker), `ui` only ([ADR-021](adr/ADR-021-media-players-and-commands.md)). `media.play` may name a `kind`, for "carry on with my book" (section 4.6): not over MQTT                                                      |
| `media.seek`                                                                                       | `ui`, `mqtt`           | With a `player` argument, `ui` only                                                                                                                                                                                                                                   |
| `media.volume`                                                                                     | `ui`                   | Always names a `player`: a speaker's own volume ([ADR-021](adr/ADR-021-media-players-and-commands.md)). The hub's Media volume is `audio.volume` ([ADR-036](adr/ADR-036-sound-categories.md))                                                                         |
| `audio.volume`                                                                                     | `ui`, `mqtt`, `voice`  | Names its category: `master`, `media`, `alarms` or `notifications`. MQTT and voice may set `media` only, and voice only while the hub plays something; every category but `media` needs the settings PIN when one is set ([ADR-036](adr/ADR-036-sound-categories.md)) |
| `media.next`, `media.previous`, `media.mute`                                                       | `ui`, `voice`          | Act on what plays on the hub (section 4.6). `media.next` and `media.previous` take a `player` too, `ui` only                                                                                                                                                          |
| `media.enqueue`, `media.shuffle`, `media.repeat`                                                   | `ui`                   | UI-only in v1 ([Music Assistant plugin](plugins/music-assistant.md#commands))                                                                                                                                                                                         |
| `timer.start`, `timer.pause`, `timer.resume`, `timer.cancel`                                       | `ui`, `mqtt`           | Plugins use `timers.suggest`, not these commands                                                                                                                                                                                                                      |
| `timer.dismiss`                                                                                    | `ui`, `mqtt`, `voice`  | Ends a timer that rings                                                                                                                                                                                                                                               |
| `timer.suggestion.accept`                                                                          | `ui`, `voice`          | Starts a timer that the panel offers, such as a recipe step's (section 4.5)                                                                                                                                                                                           |
| `notify.raise`                                                                                     | `ui`, `mqtt`, `plugin` | MQTT `alarm`/`interrupt` requires an allowlisted client; plugin requests require a per-plugin grant and configured notification source                                                                                                                                |
| `notify.dismiss`                                                                                   | `ui`, `mqtt`           |                                                                                                                                                                                                                                                                       |
| `notify.silence`                                                                                   | `ui`, `voice`          | Quiets the doorbell and other alarm notifications, which stay on screen (section 4.4)                                                                                                                                                                                 |
| `display.wake`, `display.sleep`, `display.brightness`                                              | `ui`, `mqtt`           |                                                                                                                                                                                                                                                                       |
| `entities.call`                                                                                    | `ui`, `mqtt`           | Provider access policy applies; remote protected actions require local confirmation                                                                                                                                                                                   |
| `photos.next`, `photos.previous`, `photos.pause`, `photos.resume`, `photos.show`, `photos.restore` | `ui`, `mqtt`           | Change only what is on screen; `photos.show` overrides are temporary and never change saved settings; MQTT state never includes photo contents, names or places ([Immich plugin](plugins/immich.md#commands))                                                         |
| `lists.add`, `lists.check`, `lists.uncheck`, `lists.remove`                                        | `ui`                   | UI-only in v1 ([ADR-023](adr/ADR-023-list-commands.md))                                                                                                                                                                                                               |
| `reminders.add`, `reminders.change`, `reminders.cancel`, `reminders.done`, `reminders.again`       | `ui`                   | By voice, the assistant that keeps them does the same itself ([ADR-051](adr/ADR-051-alarms-and-reminders-from-the-assistant.md))                                                                                                                                      |
| `recipe.step`, `recipe.read`                                                                       | `voice`                | The recipe on screen: going to a step, and what a step or the ingredients say. By touch, the Recipe widget does this itself                                                                                                                                           |
| `results.open`                                                                                     | `voice`                | Only something that an app on screen lists to choose from. It opens, and a web app's video plays                                                                                                                                                                      |
| `plugin.restart`, `wipe.start`, `layout.edit`, touch calibration                                   | `ui`                   | UI-only; `layout.edit` requires the settings PIN when one is set                                                                                                                                                                                                      |

Commands not listed here are UI-only until this table is deliberately updated. Commands that
plugins register follow [ADR-011](adr/ADR-011-plugin-registered-commands.md): they are
namespaced and UI-only; opening any command to further channels is the administrator's choice
in v2 ([ADR-037](adr/ADR-037-admin-command-exposure.md)). Plugin command
grants are per instance and may constrain arguments; a `notify.raise` grant must be limited to
configured sources and urgencies. A plugin cannot grant itself access.

The `voice` channel is for a plugin that is a voice assistant (section 5.1), and only for what
someone asked it for. Each such request needs the instance's grant as well as the exposure. Of the set that
[ADR-047](adr/ADR-047-voice-through-a-plugin.md) opens to voice, the table has what is built.

**Admin remote operations are not commands** ([ADR-031](adr/ADR-031-admin-remote.md)). They are
a separate API that only the admin remote can reach, so no exposure entry, grant or channel can
route one to the panel, MQTT, plugins or voice. Each operation validates its arguments, checks
re-auth where needed, writes an audit record and calls the owning service directly, so the core
still owns all state. Where the panel has a matching command, both call the same service method
([admin remote](architecture/admin-remote.md#admin-operations)).

For any non-UI request for which `requiresLocalConfirmation` resolves to true, the request remains
pending until explicitly approved through the on-device UI; the requesting channel cannot approve
or complete it. The policy may depend on the command arguments and provider policy, as with
entity actions. These controls prevent MQTT consumers, plugins, or a misheard voice request from
completing a protected action by themselves. The on-device prompt identifies the requested
action and its source, and appears in the adult reach zone (section 8). Provider policy may also
require the settings PIN to approve an action, or to perform it from the UI at all (for example
unlocking a door); this keeps protected actions out of a child's reach without introducing
profiles. Approval, rejection, cancellation, and expiry produce explicit results;
rejection or expiry never executes the command. Pending requests have a bounded lifetime, and
repeated requests cannot create an unbounded prompt queue. The timeout and coalescing/rate-limit
policy are implementation details to define and test.

### 4.2 Widgets and layout

Every widget instance runs inside a **widget frame** supplied by the shell. The frame owns the title bar, the close and expand controls, the move/resize handles (shown only in edit mode), the widget’s own on-screen keyboard and fullscreen scoping. Frames never share focus, keyboard or fullscreen state.

| Tier | What                                                                                              | Isolation                                                                        |
| ---- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| T1   | Native first-party Vue widgets (calendar, weather, timers, photos, recipes, music, watch, listen) | Same renderer; error boundary per widget                                         |
| T2   | Future: UI widgets packaged as plugins (not built; no v1 plugin needs one)                        | Sandboxed iframe with a postMessage SDK; design tokens injected as CSS variables |
| T3   | Web widgets (YouTube; Excalidraw in vx; and the Mealie, Jellyfin and Audiobookshelf web UIs)      | Own `WebContentsView` and session partition (`persist:<instanceId>`)             |

T1 identifies the implementation tier, not a singleton. Native widget types may have multiple
widget instances where appropriate, and native features may manage multiple data instances, such
as timers or calendars. Statements about T2 elsewhere in this document describe that future tier;
it arrives with third-party plugin support ([ADR-035](adr/ADR-035-plugin-manifest.md)).

What the dock and **Apps** show are **configured widgets**: a widget type with a name, an icon and,
for each capability it uses, a source: the core's default, a preference list of plugin instances,
or all instances for capabilities shown together. A mapped capability never falls back to an
instance it does not list, which keeps a children's app to its restricted account. Each launchable
type has a default configured widget; plugins may add more when an instance is created, and the
administrator may add, rename and remap them from the admin remote, not the panel. Resume is per
configured widget
([ADR-029](adr/ADR-029-configured-widgets-and-source-mapping.md)).

- **Expand** makes a widget span the neighbouring bands that hold no other person's widget: layout elements and empty bands give way, up to the compact status strip (time and date) at the top and down to the dock. It never hides the dock or another person's widget, and its controls stay at the bottom of the expanded area. Expand is the `widget.fullscreen` command. Separately, **fullscreen scoping** keeps a widget's own fullscreen inside its bounds: for T3, intercept the HTML fullscreen request (for example a YouTube video going fullscreen) and resize the view to the widget's bounds instead of the window (spike S3).
- **Frame controls:** each app widget has one compact bar of fixed height at the bottom of its frame, with its name, a hold indicator (section 4.7), **Start over**, **Minimise**, **Expand** and **Close**. **Start over** resets the widget in place, forgetting its state, for example when it is stuck or has navigated somewhere it cannot get back from. **Minimise** keeps it for resuming; **Close** closes it and forgets its state, so it next opens fresh. A web app's bar also has **Back**, **Forward** and **Reload page**, which loads the page again with its sign-in and history kept, for example when it shows its own offline page after the internet returns. Its icon (clockwise) is drawn apart from **Start over**'s (counter-clockwise around a stop square), because the two do very different things.
- **App navigation:** an app's own tabs and navigation (back, view and paging controls) stand in a column at the inline start of its frame, so the content keeps the frame's height. Tabs stack, and the controls stand in a single file below them; a button with an icon shows only the icon, its label kept as its accessible name, unless the icon alone would not say what it does (**Continue from 5 min**, **Favourites**), and the column fills from the bottom. Only controls that do not fit in one file start a second beside it, and an app with many controls (a photo) keeps them in a fixed grid, so none moves when another comes and goes. **Back** is last, at the bottom, with its label. Paging arrows (previous and next) are round. A frame narrower than 480 px keeps them in a strip at the bottom. Action rows inside a page, such as a recipe's **Start cooking**, stay labelled in the page.
- **Short frames:** an app frame shorter than 480 px and at least 600 px wide (an app in a small shared zone) spends its height on content. Its bar becomes a rail of icon buttons at the inline end, **Close** among them, the name left to the dock: one column where the buttons fit, two only where they do not.
- **Keyboard:** one in-house on-screen keyboard per frame, layouts supplied as locale data, docked to the bottom of that widget's band so it stays within the reach of the person typing. A web page shares its frame with the keyboard: while it is open the frame's bar steps aside, so a short band still leaves the page a strip above the keyboard. Where even that does not fit (a short band on a landscape monitor), the keys shrink to fit the frame and the page is hidden, but its field keeps focus and takes what is typed, whether the keyboard opened for a tapped field or from the frame's Keyboard button. In a short frame the rail steps aside while the keyboard is open, giving it the full width; where the frame is at least 900 px wide the keyboard folds its bottom row into the others, three rows of full-size keys, and the frame moves its content so the field being typed in stays in sight above it. The app is not expanded and other apps are left alone. T1/T2 receive text through their own input handling or an SDK message. T3 receives text by injecting into that view’s `webContents` (`insertText` or `sendInputEvent`), so two people can type in two widgets at once without relying on browser focus (spike S1).
- **Layout engine:** in-house and band-based ([ADR-015](adr/ADR-015-band-layout-and-reach-zones.md)). A layout is a vertical stack of full-width bands; a band holds one widget or splits into a few side-by-side slots. Widgets snap to bands and slots and do not overlap. People sharing the portrait panel stand at different heights rather than side by side, so simultaneous users each get their own band. Saved layouts are data.
- **Placement:** the person opening a widget chooses where it goes, so it lands within their reach. Widgets open into the adult or shared zone, never the stretch zone (section 8.2 covers read-only content extending upwards).
  - Dragging an app icon from the dock onto a band or slot opens the widget there.
  - Tapping an app icon without dragging shows each band or slot it can open into as a large labelled target in its own zone, and a second tap chooses one. While targets show, the rest of the screen dims and the dock's second row becomes a prompt (“Where should Kids TV open? Tap a target”) with a countdown and a **Cancel** button. Cancel, tapping elsewhere or waiting 10 seconds closes the targets without opening anything. This is the visible path; dragging is a shortcut for it.
  - In the ambient view the adult zone and the shared zone are one target each, because an app there takes the whole zone (section 8.2, [ADR-015](adr/ADR-015-band-layout-and-reach-zones.md)). The label says that it takes the place of the elements there, and that they return when it closes or with **Home**.
  - Tapping an element in the current layout (for example the ambient calendar) opens its full widget in that element's place.
  - `widget.open` over MQTT opens in the adult zone by default, and its arguments may request a zone (`adult` or `shared`) or a named band of the current layout. This changes the command's arguments, not its exposure. A widget type may define further arguments in the same way, for example the Recipe widget's `recipe` or `meal` (`today:dinner`) ([Mealie plugin](plugins/mealie.md#commands)). Its `search`, which the Music and Listen widgets and some web widgets take too, and the Lists widget's `list` are not for MQTT. It may name a configured widget (`configured`) instead of a type; a type alone opens that type's default configured widget ([ADR-029](adr/ADR-029-configured-widgets-and-source-mapping.md)).
  - A target that already holds a widget is labelled with the widget it would replace, and with “in use” when that widget holds the view. Choosing it replaces that widget; nothing is covered. A replaced widget is kept for resuming (see **Resume**), so replacing needs no undo. An MQTT request replaces the least recently used widget in the requested zone but never one that holds the view (see **Hold**); if every widget there holds, the request fails with a zone-busy result.
  - Someone who asks by voice names an app and no place. It opens in the adult zone by the same rule or, when every widget there holds the view, in the shared zone, beside what is in use. An app that is open already stays where it is. "Close that" means the app that was touched or opened last. When several things fit what someone named, such as three pies, the app opens on them, and the assistant asks which. A name that several apps share, such as "YouTube", is for the one that belongs to the person who asked, where the assistant knows that, and else for the one last used. A search for which nobody named an app is for the one that someone looks at.
- **Growing into free space:** when the adult zone holds no widget, a widget in the shared band extends up into it, so a child's video is not confined to the shared band. Its controls, including close and Expand, stay in the shared zone where the person who opened it can reach them, and Expand fills the grown bounds. In the ambient view this applies only where no element shows: elements in the other zone stay and compress (section 8.2). When someone opens a widget into the adult zone, the shared widget shrinks back to its band; that adult-zone target is labelled as shrinking it, not replacing it.
- **Edit mode:** the layout is locked by default, so a leaning arm or a cleaning cloth cannot move it. Moving and resizing happen only after the visible **Edit layout** control (`layout.edit`), under **Settings › Display**, is used, which requires the settings PIN when one is set (section 8), and which is offered only when the current layout has something that can change. In edit mode, widgets show as placeholders, the reach zones show as a strip down the side of each, with a figure for who reaches it, and a grip handle appears on every boundary between two bands and between two slots of a band; dragging it resizes. A handle between bands of two zones moves only where this layout's bands meet, never the reach zones ([ADR-024](adr/ADR-024-configurable-ambient-layout.md)). Layout elements are dragged from the picker in the dock, or from where they are, to a place between others or between two rows, which opens a gap to show where they go; or they are tapped, and then one of the places marked. A row goes with its last element, and dropping an element on the dock removes it ([ADR-024](adr/ADR-024-configurable-ambient-layout.md)). An app widget in a working layout is moved onto another slot, which swaps the two. Edit mode resets a layout to its default (the administrator's, else the shipped template); each element declares the zones it is recommended for, which edit mode advises on but does not enforce, and its minimum size, at which resizing stops unless that element's **Scroll when it does not fit** setting is on; a scrolling element shows visible scroll controls in its frame ([ADR-024](adr/ADR-024-configurable-ambient-layout.md)). Edit mode ends with **Done** or after an idle timeout. Input is pointer-events based and tracks each pointer separately, so two people can use two bands at once.
- **Hold:** a widget may declare that it is in active use, which keeps the display from returning to the ambient view while someone is present (section 4.7). T1 widgets hold directly (for example the Recipe widget while cooking); T2 widgets hold through an SDK message; for T3 the shell holds while the view is playing media, and a web widget declaration may opt in to holding while it is open.
- **Resume:** a widget that is minimised or replaced, by any means (touch, MQTT, **Home**, an automatic return to the ambient view), is kept for a resume window instead of being thrown away. Closing it with **Close** discards it. Opening a kept widget again within that window, from its dock icon, **Apps** or the **Resume** chip (section 4.7), brings it back where it left off, into whichever place the person chooses. The dock marks icons that will resume; **Start over** on the widget's bar resets it if a fresh start is wanted. The resume window depends on the widget's context; each widget type declares its own, with these defaults, configurable in settings:

  | Widget                                     | Kept until                                                                                      |
  | ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
  | Recipe                                     | Every timer it started has finished and been dismissed, and 3 hours have passed since it closed |
  | Video and music (YouTube, Jellyfin, media) | 24 hours, keeping the item and playback position                                                |
  | Web widgets in general                     | 30 minutes, keeping the page within the navigation scope                                        |
  | Photos                                     | 30 minutes, keeping the tab, list or search, scroll position and open photo                     |
  | Glance widgets (calendar, weather)         | Not kept: they reopen on today and current data                                                 |

  The core keeps a small snapshot per kept widget (for example the page, step or playback position) in the `widgets` state and persists it, so resuming survives a restart. T1 widgets supply their snapshot directly and T2 widgets through an SDK message. For T3 the shell records the view's URL and, where the widget supports it, its media position. A snapshot never contains credentials; signed-in sessions stay in the instance's own partition. `widget.open` resumes by default, and its arguments may ask for a fresh start.

- **Lifecycle:** hidden web views, including those of kept widgets, are suspended or discarded (LRU) to protect RAM; a view playing media is never discarded. A discarded view that is resumed is recreated from its snapshot. Default cap of three live web views, configurable. [ADR-033](adr/ADR-033-web-widget-views.md) keeps a view only while its widget is open, recreating it from its snapshot on resume, and hides it while a renderer overlay overlaps it.
- **Crash recovery:** `render-process-gone` on a view shows an unavailable tile with a retry button; nothing else is affected.
- **Content policy (T3):** each web widget is locked to its intent by a navigation scope (`locked` origins or one configured `domain`). Pop-ups, downloads and device permissions are denied ([ADR-010](adr/ADR-010-web-widget-content-policy.md)). Per-widget overrides and an `open` browser widget are future work; ad and tracker blocking is v2.
- **What a page lists (T3):** where a declaration says how its site is searched, the videos that it found are read from the page, so that someone can choose one by voice. The hub reads them only while they are on the screen and a voice assistant may use them, and forgets them with the page ([ADR-050](adr/ADR-050-reading-web-app-results.md)).

### 4.3 Dock

A persistent dock along the bottom of the panel, in the shared reach zone (section 8). It is part
of the renderer and is always visible, including while a widget is expanded. It holds:

- **Home**, which returns to the ambient view (`layout.apply` with the ambient layout). Every open widget, including one in the shared band, leaves the layout and is kept for resuming;
- **Timer**, the quick-start path for timers (section 4.5);
- running timers and now-playing controls, shown whenever the current layout does not show them
  within reach itself (for example when another widget has replaced the ambient timers and
  now-playing band, or when a user has placed the timers element outside the shared zone or now
  playing in the stretch zone, [ADR-024](adr/ADR-024-configurable-ambient-layout.md));
- **Resume**, a chip shown after an automatic return to the ambient view, which restores the
  previous layout and widgets in one tap (section 4.7);
- the launcher: pinned apps (configured widgets, section 4.2), chosen and ordered under **Settings › Dock** (up to six; by
  default Recipes and Draw), with the open ones highlighted and marked with an eye in the top corner
  and the ones kept in the background marked there with layered windows, and **Apps**, which lists
  every app whether or not it is pinned, with the same marks, so nothing left out of the dock is
  out of reach. **Apps** carries the count of notifications that timed out unseen, and opens the
  notification center from beside **Wi-Fi** (section 4.4).
  **Settings › Dock › Rearrange apps** opens **Apps** to change the order there: drag an app (the
  others slide apart around an empty slot where it would go), or tap it and then the place it
  should go. **Done** returns to **Settings › Dock**, and **Default order** undoes
  it. The dock keeps its own order, and an app added later goes at the end. An app
  that is not set up (a required capability has no configured provider) is hidden from both, and a pinned one keeps its place for when it
  is. **Settings › Dock › Show apps that are not set up or not working** shows them anyway,
  marked **Not set up**. Icons open widgets by drag or by tap and target
  (section 4.2);
- the voice assistant, while it is asked and answers and the current layout has no place for it
  (section 8.1). Whatever the screen shows, a light along the dock's top edge says that it listens,
  thinks or speaks.

While the layout is being edited, the elements that can be added and the editing controls replace the launcher, **Home**,
**Timer** and **Apps** in the top row, because nothing opens until **Done**. Running timers stay in
the bottom row, because the layout shows placeholders rather than live timers
([ADR-024](adr/ADR-024-configurable-ambient-layout.md)).

### 4.4 Notifications

```ts
type Urgency = "info" | "notice" | "alarm" | "interrupt";
interface Notification {
	id: string;
	key?: string; // same key updates in place (deduplication)
	urgency: Urgency;
	title: string;
	body?: string;
	content?: { kind: "camera" | "widget" | "none"; ref?: string };
	actions?: Array<{
		id: string;
		label: string;
		commandId: string;
		args?: unknown;
	}>;
	timeoutMs?: number; // default per urgency
	interruptPolicy?: {
		pauseMedia: boolean;
		resumeOnDismiss: boolean;
		downgradeAfterMs?: number; // unanswered interrupt becomes a notice
	};
}
```

| Urgency   | Behaviour                                                                                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| info      | Toast, never blocks input; times out after 5 s by default                                                                                                                          |
| notice    | Banner that stays until dismissed, acted on or timed out (default 5 min)                                                                                                           |
| alarm     | Persistent, audible, escalating; times out after 10 min by default; above widgets                                                                                                  |
| interrupt | Overlay above everything. Pauses media per policy, shows attached content (for example the door camera), dismissible, resumes media on dismiss. The doorbell is the reference case |

**Timeouts.** By default every notification times out, and more severe ones show longer
([ADR-038](adr/ADR-038-notification-timeouts-and-center.md)). The administrator sets the
default for each urgency on the admin remote (`notifications.timeouts` in `config.jsonc`, each
with its unit, such as `"5s"`, `"10m"` or `"2h"`: info 5 seconds, notice 5, alarm 10 and
interrupt 10 minutes by default), from 1 second up to 24 hours in any order, or sets an urgency
to never time out. A
sender's own `timeoutMs` overrides the default for that notification. An interrupt's timeout
counts from the ring, through its downgrade (below).

Higher urgency pre-empts lower; interrupts queue behind an active interrupt. An alarm or an
interrupt ends wipe mode; other notifications queue during it. An alarm or an interrupt also turns
the display on, whatever turned it off, and so does raising one again that is still showing (a
second ring).

Dismiss and stop controls for notices, alarms and interrupts appear in the shared reach zone
(section 8), so anyone can reach them. That is the default: the panel's **Settings › General**
and the admin remote can open notification cards and interrupts higher instead, as a percentage
of the screen from the top (`noticeTopPct`), for example to keep young children from dismissing
them, with a warning that Dismiss may then be out of their reach. Cards never cover the dock or
leave the screen; when they would, they move up, and an interrupt keeps its camera picture whole.
Timer alarms keep their own full-screen takeover. Alarms and interrupts are visual as well as audible, because
kitchens are noisy and not everyone hears well: the notification pulses in colour and brightness
at no more than one cycle per second, and uses a steady high-contrast state instead when reduced
motion is set. Nothing flashes faster than three times a second. An alarm rings (below). An
interrupt chimes once as it is raised, at the Notifications volume, and stops at once when it is
dismissed. When the display was off it chimes once more as the display's sound comes back.
`notify.silence`, for "stop" said to a voice assistant, ends the sound of an alarm or an interrupt for
good and leaves it on screen, so that nobody loses the camera picture.

**Unanswered interrupts.** An interrupt that nobody dismisses is downgraded after
`downgradeAfterMs` (doorbell default: 2 minutes) to a notice that records the time and keeps the
first camera image shown, taken as the bell rang, so it shows who rang (for example “Doorbell
14:03”). A ring after the notice appears is a new interrupt with its own first image. The image
is held in memory only and is
not persisted. Media paused by the interrupt stays paused, because someone may have gone to the
door; the notice offers a **Resume** action while it shows. It still ends when the interrupt's
timeout runs out (the doorbell: 10 minutes after the ring); media stays paused, and Now playing
resumes it.

**Ringing.** An alarm rings until it is dismissed, or for a time the administrator sets
(`notifications.alarms.ringFor`), after which it is quiet for another
(`ringAgainAfter`, 5 minutes by default, or never) and rings again
([ADR-044](adr/ADR-044-alarm-ringing-and-center-contents.md)). It shows throughout. The display
stays on while an alarm rings and turns on when one starts or rings again, because a panel's only
speaker may be its display; a command that turns it off meanwhile does not keep it off.

**Notification center.** Every notification that ends is kept in the notification center until
it is archived, one at a time or all at once, with how it ended (timed out, not answered,
dismissed or done). The center keeps at most 100 and archives entries by itself after 7 days. It
survives a restart but is not in backups, and keeps no camera pictures. `info` toasts raised
from the panel itself confirm what someone just did and are not kept. Finished timers are not
listed, because they show until they are stopped. An interrupt that repeats, such as a visitor
ringing again, keeps one entry, and the administrator can keep interrupts out altogether
(`notifications.center.interrupts`, [ADR-044](adr/ADR-044-alarm-ringing-and-center-contents.md)). It opens from **Apps**,
beside **Wi-Fi**, and lists the notifications showing now, which can be dismissed there, above
the ended ones. Those that ended without anyone dismissing or acting on them are counted on a
badge on **Apps** and on the center's button until the center is opened. A configured Home Assistant
doorbell source may raise an interrupt through either the Home Assistant WebSocket plugin path or
an explicitly allowlisted MQTT client.

**Reminders.** A reminder from the voice assistant that is due is a notice with **Done** and **In 10
minutes** ([ADR-051](adr/ADR-051-alarms-and-reminders-from-the-assistant.md), section 8.6). It turns the
display on, which other notices do not, and chimes once at the **Notifications** volume where nothing says it
aloud. In a quiet time of the room, or when it was missed while the assistant was away, it does neither. It shows
the time that it was for, and whom. Dismissing it is the same as **Done**. When somebody answers it by voice or on
another display, it goes by itself. When nobody does, it goes to the notification center like any notice.

**Camera content is time-critical.** For a doorbell, seeing who is there quickly matters more
than picture quality, so camera content loads progressively and never waits on a slower step:

1. The interrupt overlay appears immediately when the notification is raised, with a placeholder
   in the camera area. It does not wait for media to pause or for any camera data.
2. The first still image is requested at once and shown as soon as it arrives. The still is
   refreshed about once a second. In v1 this is the whole picture; live video (step 3) is vx.
3. vx: live video is negotiated in parallel with the first still and starts with the fastest-starting option the provider offers (typically a
   lower-latency protocol or a lower-resolution stream), then upgrades to a higher frame rate or
   quality if one is available.
4. Each step replaces the previous one only once it has a decoded frame to show, so the camera
   area never goes blank. If a later step fails, the overlay keeps the best content it already
   has.

Provider-specific means of doing this, such as the Home Assistant snapshot and stream APIs, are
specified in the provider's plugin document. Latency targets are in section 10.

**Deduplication uses `key`.** A notification whose `key` matches an active or queued
notification updates that notification in place; it does not re-alert, re-pause media or queue a
second copy. Sources that can deliver the same event by more than one path (such as the
doorbell) must be configured with the same `key` on each path. Keys that are no longer active may
be reused.

### 4.5 Timers

A timer stores an **absolute end time** (epoch ms), label, origin (instance, widget, recipe step) and state (`running`, `paused`, `finished`, `dismissed`). Timers persist to disk and survive restarts, and are published retained over MQTT so other instances can display or announce them. A finished timer raises an `alarm`. Plugins can _suggest_ timers through the `timers.suggest` SDK operation (for example a Mealie step with a duration); the UI then offers “Start a timer?” as a button, and only a person accepts it, with a tap or by voice.

**Quick start.** Starting a timer is the most common kitchen action, so it takes two taps: the
dock's **Timer** button opens preset chips (1, 3, 5, 10 and 15 minutes, configurable, plus
**Custom**, which opens a number pad that fills hours, minutes and seconds from the right, as on a
microwave: 1, 3, 0 reads 01:30), and tapping a chip starts the timer with `timer.start`. A
label is optional and can be added afterwards from the running timer. Tapping a running timer
in the dock opens its controls: pause or resume, add a minute, or cancel.

**Where timers are kept.** Timers come from one source at a time
([ADR-049](adr/ADR-049-one-timer-source.md)): this hub alone, or a list that a provider keeps, such as
the one that the hub's voice satellite has in Home Assistant. On that list, the timers that people set by
voice and on the panel are the same ones, and are changed and stopped from either. The administrator
chooses on the admin remote. **Automatic**, the default, is the satellite's list while a voice assistant is set
up, and this hub otherwise. The hub counts and rings for its timers by itself whatever the source, so they
carry on while Home Assistant is away.

**Alarms.** An alarm that the voice assistant keeps (section 8.6) rings as a timer on that list. Such a timer
offers **Snooze**, for ten minutes, in place of one more minute.

**Alarm sounds.** Skyhold ships six timer sounds, synthesised in-house so no sound file is
bundled: the default beeps, **Chime**, **Marimba**, **Kitchen bell**, **Cuckoo** and **Fanfare**. A
recorded sound would be authored in-house or clearly licensed and recorded in the licence report.
Users can add their own MP3 files to a `sounds` folder in the app data directory. Settings lists
the shipped sounds plus every file in that folder that decodes
successfully, and lets the user choose a sound for timers (and later per alarm type). A file that
fails to decode is listed as unavailable rather than breaking playback, and a missing chosen
sound falls back to the default.

**Sound output.** The admin remote owns the hub's audio pipeline: it chooses the output (for
example HDMI or the 3.5 mm jack, or automatic, the system's choice) and tunes how media is
levelled, below. Outputs that share one sound card, such as a laptop's speakers and its HDMI, are
all listed, and choosing one switches the card to it. A display's own sound goes while the display
is off, so the chosen output is applied again each time the display wakes, for up to half a minute
until it is there. The panel has every level that affects a sound in one list, Settings › General
› Sound output, which also says which output is playing
([ADR-036](adr/ADR-036-sound-categories.md)):

| Volume              | What it covers                                                                       | Changed by                                                          |
| ------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| **Master**          | Everything the hub plays: the platform output                                        | The panel only; needs the settings PIN                              |
| **Media**           | Casts, the hub player, the Music, Watch and Photos players, every web widget's sound | The panel, cast senders, MQTT, voice                                |
| **Alarms**          | Timers                                                                               | The panel only; needs the settings PIN                              |
| **Notifications**   | The doorbell and other alarm notifications                                           | The panel only; needs the settings PIN                              |
| **Voice assistant** | What the hub's own voice satellite says and rings, where there is one (section 4.8)  | The panel and the admin remote; on the panel needs the settings PIN |

Each is 0 to 100, and all but the voice assistant's are always present; what plays is Master times its category. Every slider uses
the cubic volume curve the master volume has (gain = position³), so 50 is about −18 dB. Any category can be
0: a silenced timer or doorbell still shows on screen, and dismissing never needs the PIN. All
are set with `audio.volume { level, category }`, whose category is required, so nothing sets
Master by leaving it out; for Media a `step` in place of the level goes up or down from where it is. Media is one level for every hub source: a cast sender's volume control,
each widget's slider, the dock's Now playing and Home Assistant read and set the same number,
while a mute stays the playing session's own. The output choice and the volumes are saved for
this host and are not included in backups. Alarm and notification sounds play on the display's
own speakers by default.

**While a voice assistant listens or speaks,** the hub plays more quietly, so that people are heard and
the answer is too ([ADR-048](adr/ADR-048-voice-satellite-on-the-hub.md)). Media
drops to a tenth of its level, and alarms and notifications to a quarter: an alarm is never lowered
to silence, and is back at its own volume after half a minute at most, whatever the assistant does.
Sound drops at once and comes back gently. The volumes people set stay as they are. The administrator can have
media go silent instead of quieter; it plays on either way.

Remote speakers are v2: alarm and notification sounds may also play on a room speaker that a
provider already lists in `media.players` (for example as a Music Assistant announcement), falling
back to the display speakers when it is unavailable. The mechanism is decided with v2; Skyhold
does not serve sound files over the network.

**Media sound processing.** Music services normalise loudness well below full scale (Music
Assistant aims at −14 LUFS), so at one master volume music plays far quieter than the timer. The
hub's own media (audio casts, the hub player, and the Media, Watch and Photos players) is
therefore levelled in three stages, all set on the admin remote and none on the panel
(`settings.core.audioProcessing`):

1. **Maximum cast volume** (0–100, default 80): the highest Media volume any cast sender may
   set, such as a phone or Music Assistant over DLNA. The core holds every cast target's sender
   to it, a change applies to the next request at once, and the panel can still go higher.
2. **Boost** (0–24 dB, default +9 dB).
3. **Limiter** (on or off; threshold, knee, ratio, attack and release, default −3 dBFS, hard knee,
   20:1, 3 ms, 250 ms), which keeps the lifted peaks from distorting.

Before the boost, each element plays at the Media volume times its source's **level
adjustment**: a percentage from 25 to 200 (default 100), set per plugin instance on the admin
remote, which evens out sources such as a loud YouTube and a quiet audiobook
([ADR-036](adr/ADR-036-sound-categories.md)). The timer and the doorbell are not processed. Web
widgets are held to the Media volume times their instance's level by the volume bridge, not
boosted (section 4.6). Where the panel's audio engine cannot start, media plays unprocessed at
that level, at most full scale.

### 4.6 Media session and casting

The core keeps one media session (state, title, artist, artwork, position) fed by whichever widget or cast source is playing, and exposes it to the dock and MQTT. A DLNA/UPnP MediaRenderer plugin (SSDP discovery, AVTransport, RenderingControl, ConnectionManager) lets Home Assistant, Music Assistant and phones cast audio and video to the hub, and playback appears in a media widget. Build it on Node built-ins (`dgram`, `http`). Home Assistant’s MQTT discovery has no media_player platform, so DLNA is the zero-config route (spike S7).

Only one source on the hub is audible at a time, across widgets of every tier and cast sources; any number may play muted, such as slideshow clips beside a video. A source that starts playing with sound pauses the one that had it (newest wins), and the paused widget says what paused it. Web widgets take part through a fixed media bridge the shell runs in an isolated world, which reads what is playing and can pause and resume it; a page it cannot reach is muted instead ([ADR-022](adr/ADR-022-one-audible-source-and-web-media-bridge.md)). Its volume part runs in every web widget that plays sound and holds the page's media to the Media volume times the instance's level adjustment, through a gain of its own so the page's own slider still works within it; media it cannot route has its volume set instead, and a page whose media it cannot reach plays muted ([ADR-036](adr/ADR-036-sound-categories.md)).

A media command that names no player acts on what plays on the hub, or else on what was paused last. **Next** goes on to whatever follows there: a track, a chapter, an episode, a live channel, or the next video of a web app that has a key for it ([ADR-050](adr/ADR-050-reading-web-app-results.md)). **Previous** goes back to the one before; only the panel's own button starts the present one again first. Music from a provider's queue moves on for every speaker of its group. With none left, and with a cast whose sender keeps its queue to itself, what plays goes on and the command says why. **Play** can name a kind of thing, for "carry on with my book": it then plays what was paused here of that kind, whatever plays now and however long ago it was.

**Mute** turns off the sound of what plays just then. It is not a volume: it lasts over the next track, and ends when the Media volume is changed, when something else starts to play, or when what is muted is stopped. Alarms, the doorbell and speakers elsewhere are heard all the same.

Speakers elsewhere in the house are not the hub's media session. A provider of `media.players` (for example [Music Assistant](plugins/music-assistant.md)) lists them, and the `media.*` commands act on one when given a `player` argument ([ADR-021](adr/ADR-021-media-players-and-commands.md)). Now playing also follows speaker groups: when the hub or one configured **room player** is a member of a playing group, it shows the group, and play and pause act on the whole group; otherwise it shows the room player when the hub's own session is empty. Neither holds the view, and the doorbell pauses only the hub's own playback ([ADR-021](adr/ADR-021-media-players-and-commands.md#now-playing-d4)).

The hub can also play audio from a library it browses, with no multi-room audio service in between: the core keeps one **hub player** queue, which the renderer plays in a single audio element outside every widget, so music and books carry on when their widget closes (a book only while its Listen widget is open or minimised: closing it stops the book). It is a source of the hub's media session like any other, so the audio rule, the doorbell, Now playing and MQTT pause reach it; providers receive its progress for their own resume points ([ADR-030](adr/ADR-030-hub-audio-player.md)).

### 4.7 Presence and display power

Presence comes from a plugin capability (for example the kitchen PIR via Home Assistant). Someone
following a recipe or a video often goes several minutes without touching the screen, so the
return to the ambient view (section 8.1) is presence-aware:

- With no widget holding the view (section 4.2), the display returns to the ambient view after a
  configurable period without touch (default 2 minutes).
  Opening an app, going to one that is open or applying a layout, from any channel, starts the
  period again, so an app an automation opens over MQTT long after the last touch stays for the
  full period. So does going to another step of a recipe by voice.
- While a widget holds the view, the display stays as it is for as long as presence continues. It
  returns once there has been neither touch nor presence for a configurable period (default
  5 minutes).
- Without a presence provider, a hold keeps the view for at most a configurable limit since the
  last touch (default 30 minutes).
- A video playing on screen (a web widget's, with sound or muted, or the Watch widget's) never goes
  away, whatever presence and touch say, and the display neither dims nor turns off while it
  plays; a display these rules dimmed or turned off wakes. Once it pauses or stops, the periods
  above and below count from then. A display turned off by a command stays off.
- Other media playing on the hub (the hub player, a cast, a web app in the background, the Watch
  widget minimised) keeps the display on, because a panel may have no speaker but the display's
  own. It may dim, and it does not hold the view. Media starting
  wakes the display, even one turned off by a command; a command to turn it off while media
  plays is obeyed. Once it stops, the display-off period counts from then. The Photos slideshow
  is not media here.
- A press or key inside a web widget's page counts as touch, and as using that app.
- Opening an app by voice wakes the display. So do choosing from what an app lists, going to a step of a
  recipe and starting a timer.

While a widget holds the view, a hold icon on its bar says so (labelled, for example, “Recipe is
staying open”), so nobody is surprised that the display has not gone home.
After an automatic return, the dock shows a **Resume** chip for 30 minutes, or until the layout
next changes, which restores the previous layout in one tap, with its widgets resumed (section 4.2). Running media and timers
continue throughout.

Whether or not a widget holds, the display dims and then turns off after a period without
activity, and activity turns it back on. Only the administrator sets this, in `config.jsonc`
(`displayPower`) or from the admin remote; the panel's settings do not show it:

- **What counts as activity:** presence, touch, or both (the default). Presence counts only while
  a presence provider is available and its data is fresh. Playing media always keeps the display
  on (above).
- **Display off:** after a number of minutes without activity, or never. The default is 5 minutes
  when presence counts and a provider is available, otherwise 20 minutes since the last touch.
- **Dimming:** after a number of minutes, or never, to a set brightness (default 30%). The default
  is a minute before the display turns off (halfway, when that is under two minutes), or
  10 minutes when it never does.
- A touch on a dimmed or dark display always wakes it, as does `display.wake`, and starts the
  period again, whatever counts as activity. With presence alone and no presence information (no
  provider, or a stale one), the display neither dims nor turns off, and wakes if it had, because
  nothing could wake it again.
- A touch on a dark display only wakes it: it presses nothing on the screen. Some panels light up
  only after their touch controller already answers, so touches are also ignored for a while after the
  display turns on, however it was woken. The delay differs by panel, so the administrator sets it
  (default 2.5 seconds, 0 to 10; 0 turns it off).

Display power and brightness use the first available of:

1. a `display.control` provider for the attached monitor, such as the
   [Dell C5522QT plugin](plugins/dell-c5522qt.md) (vx) over RS-232 through a USB serial adapter, or the monitor's LAN control interface;
2. the platform adapter (for example output power management through the compositor);
3. software dimming: an overlay that darkens the picture, which always works.

The `display.wake`, `display.sleep` and `display.brightness` commands route through this chain.
Monitor-specific control is only offered when a provider reports the monitor supports it.

### 4.8 The hub as a voice satellite

The hub may be the microphone and the voice in its room, for any assistant in Home Assistant and without a
plugin ([ADR-048](adr/ADR-048-voice-satellite-on-the-hub.md)). It is off until the administrator installs it on the
admin remote. The program is Linux Voice Assistant, fetched from its makers and run by a user of its own that reaches
nothing of the hub's but one speaker and one microphone, which the hub makes for it.

- **Talking to it:** the wake word, or a touch on the Assistant element. A touch while it listens or speaks ends
  that. What it does, what it heard and what it says are shown as for any assistant (section 8.1).
- **Switching it off:** a button on the element, and a switch beside the volumes. The hub then passes on no sound
  at all, whatever Home Assistant says, until someone switches it on again. The button needs no settings PIN.
- **The microphone** is the one that the administrator chooses, or the usual one. When it is unplugged, nothing takes
  its place: the hub never listens to its own speaker instead.
- **Going on after an answer** without the wake word: the hub ends that wait when nobody has begun to speak within
  5 seconds, or as long as the assistant says, and at once while it plays something. After a question it waits up to 10
  seconds, also while something plays, which stays turned down for the answer. It never cuts off someone who is speaking.
- **Timers** that both have ring from the hub only, and end in both places together.
- **When it fails,** the element says that it cannot be reached and health says so after a minute. The panel and its
  other sound go on.

## 5. Plugin system

### 5.1 Kinds and manifest

Kinds: `datasource` (Home Assistant, external APIs), `webwidget` (T3), `cast-target` (DLNA),
`voice` (a voice assistant, [ADR-047](adr/ADR-047-voice-through-a-plugin.md)); later `widget` (T2)
and `avatar`. T1 widgets are native first-party
UI and are not packaged as plugins. One plugin may provide several kinds.

Only bundled first-party plugins load in v1. A plugin describes itself in two places:

- **Static manifest** ([ADR-035](adr/ADR-035-plugin-manifest.md)): the `skyhold` block of its
  `package.json`, validated by the SDK against
  [`manifest.schema.json`](../packages/sdk/src/manifest.schema.json) and read by the shell without
  running the plugin. It declares the SDK `apiVersion` it needs; everything it may claim in
  `hello` (`provides`, `kinds`, `queries`, `commands`, `commandDecls`, `media`, `progress`);
  `commandRequests`, the grants it may be given; and for the admin remote `purpose`, `help`,
  `credentials` (key names), `connections` (for each key, the setting that holds its URL and the
  only HTTPS origin that URL may have), `pairing` (which parts of the service's pairing code are which
  setting and key), `defaultSettings`, `experimental`, and for a declarative
  plugin its `webWidgets`. The hub starts no instance of a plugin whose manifest is missing,
  invalid or needs a newer API.
- **`hello` reply:** what the running instance offers
  ([`protocol.ts`](../packages/sdk/src/protocol.ts) `HelloResult`). Its claims must lie within the
  manifest, or the host refuses the instance. Only configured widget templates (`widgets`,
  ADR-029), `webWidgets`, `castDeviceId` and `webPages` depend on the instance.

Each instance is configured in `config.jsonc`: plugin, settings, `grants` (chosen by the
administrator from the manifest's `commandRequests`; others are ignored), `enabled` and
`restricted`. The manifest's `settings` schema describes the settings: the admin remote builds
each instance's form from it (JSON stays beneath, and UK Transit keeps its own page) and refuses
settings it does not accept, and the plugin still checks them itself. `locales` gives the
plugin's own text in further languages. `network` declares the hosts it may contact; the SDK's
checked `fetch`, WebSocket and HTTP request refuse others, and the Config page shows them. This is
transparency, not enforcement (section 15). `memory` declares a limit, and optionally a warning
level; the shell restarts an instance that stays above its limit and shows a warning above the
other, and an administrator may override both for an instance.

Plugins integrate external systems, provide capabilities, and report health. They must not own
authoritative Skyhold state, access core state directly, or bypass the command system. Every
plugin instance is isolated from the core and other instances and interacts with them only across
the SDK boundary. The runtime is one Electron utility process per datasource, cast-target or
voice instance and no code host for web widgets
([ADR-012](adr/ADR-012-plugin-hosting.md)). Web widget declarations include a navigation scope
([ADR-010](adr/ADR-010-web-widget-content-policy.md)). A plugin that is only web widgets, such as
YouTube, is declarative: its manifest lists the declarations and nothing of it runs
([ADR-033](adr/ADR-033-web-widget-views.md)).

Every plugin has a plugin document, created from [the template](templates/plugins.md) and
approved by the maintainer before its implementation starts.

### 5.2 Instances and accounts

A plugin **instance** is plugin plus account plus settings. There are no profiles: YouTube instances for two adults and one for the children, for example, are simply three instances with three accounts and three session partitions, and a household adds as many as it has accounts. Anyone may open any instance. Credentials live in a 0600 file under the app data directory, encrypted with a data key wrapped by a systemd credential on appliances or by Electron `safeStorage` where a real keyring exists. If neither is available, credentials are stored in plaintext only after the user acknowledges it, with a standing warning on the admin remote (not the panel). Credentials are never logged ([ADR-014](adr/ADR-014-credential-storage.md)).

### 5.3 Capabilities

Widgets bind to typed capabilities, never to a specific plugin, so providers are swappable.
The [capability catalog](architecture/capabilities.md) lists the initial capability IDs and
their purposes. Capability schemas live in `packages/sdk` and are versioned. Provider data is
untrusted: the core checks every field, keeps only those the contract defines and normalises their
text before any consumer sees it, and the UI renders it only as text
([ADR-041](adr/ADR-041-plugin-data-is-untrusted.md)).

When several plugin instances provide one capability, each configured widget's source mapping
says which it uses; otherwise the core chooses, never choosing a restricted instance
([ADR-029](adr/ADR-029-configured-widgets-and-source-mapping.md)). Commute has such a mapping for each of its
pages, although it is only a glance element
([ADR-034](adr/ADR-034-commute-pages-and-departures.md)).

### 5.4 Protocol and supervision

JSON-RPC 2.0 across the SDK boundary ([`protocol.ts`](../packages/sdk/src/protocol.ts)):
`hello`, `capabilities`, `subscribe`, `state.update`, `capability.query`
([ADR-020](adr/ADR-020-capability-queries.md)), `command.invoke`, `timers.suggest`, `health`,
`log`, `heartbeat` and `shutdown`; and for the admin remote ([ADR-031](adr/ADR-031-admin-remote.md))
`probe` (a read-only connection test with unsaved settings), `signIn` and `lookup` (choices for a
settings form). Images and video a plugin fetches reach the
renderer through the media path ([ADR-019](adr/ADR-019-plugin-media-path.md)), never as provider
URLs. A plugin's
`command.invoke` request is evaluated as the `plugin` channel and must be in that instance's
`grants`. The `timers.suggest` operation
creates a user-facing suggestion and does not start a timer. The host mechanism and transport are
defined in [ADR-012](adr/ADR-012-plugin-hosting.md). An unavailable plugin restarts with exponential backoff (1 s to
60 s); after repeated failures in a window a circuit breaker marks it `down` until the user taps
retry. Each instance reports `health: ok | degraded | down` with a reason, and widgets show
last-known data with its age when a provider is degraded. A degraded provider may name which of its data
that is, such as the calendars when one cannot be read, or none, for a warning about what still works. The rest
stays current and usable. A reason is a key with params and its
English text, so it is shown in the reader's language; a raised error's message is shown where no
key is given ([ADR-043](adr/ADR-043-health-text-in-locale-files.md)).

### 5.5 Home Assistant plugin (first plugin)

Uses `home-assistant-js-websocket`. Provides `entities`, `calendar.events`, `weather.current`, `weather.forecast`, `camera.stream`, `presence`, `travel.time` (commute sensors), `lists` (Home Assistant to-do lists) and `timers` (the timer lists of its voice satellites). Entity actions are issued through `entities.call`. Entity access and visibility have per-domain defaults with per-entity overrides. Doorbell events received over the WebSocket path may request `notify.raise` through the SDK under the configured plugin grant. Camera behaviour, entity access policy, doorbell routing and best-effort visibility filtering are specified in [the Home Assistant plugin document](plugins/home-assistant.md).

## 6. MQTT interface

For v1, the core is an MQTT 5 client of a separately hosted broker; Home Assistant’s Mosquitto
is the default setup target, but another compatible broker may be configured. Skyhold does
not bundle or host a broker in v1. Instances configured to use the same broker can exchange the
MQTT data Skyhold exposes, including retained timer state. A future optional self-hosted
broker may simplify multi-instance setups, but is not a v1 requirement. See
[ADR-005](adr/ADR-005-mqtt-broker-topology.md). The instance id is configurable (default:
hostname).

```text
skyhold/<id>/status                online | offline (retained, last will)
skyhold/<id>/state/<path>          JSON, retained, mirrors selected state paths
skyhold/<id>/timers/<timerId>      JSON, retained; empty payload removes
skyhold/<id>/cmd/<commandId>       JSON args; MQTT 5 response topic and correlation data carry results
skyhold/<id>/event/<type>          JSON, not retained (notification.raised, widget.opened, ...)
skyhold/<id>/notify                JSON Notification; convenience ingress for notify.raise
skyhold/<id>/from/<client>/cmd/<commandId>   as cmd/, from an identified client (ADR-018)
skyhold/<id>/from/<client>/notify            as notify, from an identified client (ADR-018)
skyhold/<id>/ha/state              JSON summary for Home Assistant discovery entities, retained
skyhold/<id>/ha/<entity>/<action>  plain payloads from discovered switches and buttons
```

The administrator may change the first part of every topic (`mqtt.baseTopic`, default `skyhold`) and Home Assistant's discovery
prefix (`mqtt.discoveryPrefix`, default `homeassistant`) on the admin remote. The two may not be
the same or inside one another. The topics below the instance id are the contract and are fixed.
Broker ACLs follow the base topic.

- `/notify` is an adapter to the `notify.raise` command, not a separate execution path. It uses the same schema validation, MQTT exposure policy and authorization as `skyhold/<id>/cmd/notify.raise`.
- Only commands whose `exposure` includes `mqtt` are reachable; others are rejected and logged. A command marked `requiresLocalConfirmation` remains pending until approved through the on-device UI; MQTT cannot provide that approval.
- Commands referenced by notification actions are resolved through the command registry and must pass their own exposure and confirmation checks. MQTT notification ingress is authenticated, size-limited and rate-limited per client.
- MQTT notification ingress accepts `info` and `notice` by default. `alarm` and `interrupt` require an explicit allowlist entry for the authenticated MQTT client, identified by the `from/<client>/` topics and the broker's ACL ([ADR-018](adr/ADR-018-mqtt-client-identity.md)). A configuration option may also allow them from unidentified clients; it is off by default. This MQTT-specific restriction does not change the Home Assistant plugin's separately configured notification behaviour.
- Mirrored state paths are a fixed allowlist (`display` and `settings.core.locale`), to keep traffic small.
- Other instances may subscribe to `skyhold/+/timers/+` to show or announce each other’s timers.
- **Home Assistant discovery:** publish one device with a small entity set: sensors (active timer count, now playing, active widget), a switch (display on/off), a number (the hub's Media volume, [ADR-036](adr/ADR-036-sound-categories.md)), buttons (dismiss notification, wake) and `notify`. Media-player behaviour comes from the DLNA renderer, not MQTT. The Now playing sensor gives the title by default; the admin remote can keep titles off the broker, and it then says only that something plays.
- Support username/password and TLS, and document ACLs for the `skyhold/#` tree.

## 7. Platform layer

### 7.1 Session and rendering

On Linux a systemd unit starts sway with a generated kiosk configuration (one fullscreen app, no bar, borders or keybindings; touch and pen mapped to the panel output, [ADR-027](adr/ADR-027-sway-kiosk-compositor.md)), and sway starts the Electron app fullscreen on Raspberry Pi OS Lite or Debian. No desktop sits underneath, so there are no edge swipes or stray windows. On a normal desktop the same app runs windowed with the platform adapter stubbed, for development. Start with an install script or .deb; a flashable image comes later.

Render a **logical canvas** whose short edge is 1080 CSS px and whose long edge follows the
display's shape, in portrait or landscape (at most 2.5 times the short edge): 1080x1920 on the
reference panel in portrait, 1920x1080 on a 16:9 display in landscape, 1080x1728 on a 16:10
portrait monitor. The renderer reports its window's shape (UI-only `layout.viewport`), the core
derives the canvas (`layout.canvas`) and lays out on it, and the renderer scales it to fit. Native
4K output runs at device scale factor 2. Layout is fluid and container-query driven. Landscape
uses the same full-width bands and reach zones; a default arranged for landscape (columns) is
future work. Skyhold uses one display. On a host with a built-in screen (the laptop), the
kiosk session disables or ignores that output and maps touch to the panel.

### 7.2 Platform adapter and system helper

```ts
interface PlatformAdapter {
	display: {
		setPower(on: boolean): Promise<void>;
		setBrightness(pct: number): Promise<void>;
	};
	audio: {
		listSinks(): Promise<AudioSink[]>;
		setDefault(id: string): Promise<void>;
		clearDefault?(): Promise<void>; // back to the system's choice
		getVolume(): Promise<number>;
		setVolume(pct: number): Promise<void>;
	};
	touch: {
		applyCalibration(matrix: number[], outputId: string): Promise<void>;
	};
	system: { reboot(): Promise<void>; checkUpdates(): Promise<UpdateInfo> };
}
```

Implementations: `linux-kiosk` (talks to `skyhold-system` over a Unix socket; a narrow allowlist of operations; minimal privileges under systemd) and `dev-stub`. Other devices play on the hub's speakers by casting to its DLNA renderer (section 4.6), not through the platform adapter.

### 7.3 Calibration and wipe mode

**Calibration (vx):** v1 has no wizard: sway maps touch to the panel output, and an administrator can set a calibration matrix by hand in the admin remote's kiosk settings ([ADR-032](adr/ADR-032-system-helper.md)). In vx a UI wizard shows targets, computes an affine matrix, and asks the adapter to apply it as a libinput calibration matrix plus a touch-to-output mapping (important on the laptop, whose built-in screen is present but unused). Needs on-hardware verification (spike S6).

**Wipe mode:** a top-most overlay swallows all input for a countdown (default 60 s) and dims the display. The panel's optical touch registers a cloth or a resting forearm like a finger, so exit needs something a cloth cannot do: a two-finger hold for 2 seconds on a labelled control in the shared reach zone (“Hold with two fingers to finish”), or the countdown ending. A visible **+30 s** control extends the countdown. Alarms and interrupts end wipe mode; other notifications queue.

**Palm rejection (vx):** the reference panel rejects palms itself and reports no contact size
([S6](spikes/S6-touch-and-pen.md)), so v1 adds nothing. For panels that report contact size: outside
wipe mode, the UI ignores contacts larger than a configurable size (`PointerEvent.width` and
`height`).

**Simultaneous input:** the requirement is two pens and up to 20 touch points at once, each its
own stroke or gesture. The reference panel delivers both (two pens as separate tablet devices, 20
contacts through libinput), but three limits apply on the way to the page
([S6](spikes/S6-touch-and-pen.md)):

- Chromium passes on at most 16 touch points.
- Only one pen reaches the page at a time.
- The panel reports no touch while a pen is down.

**v1 known limitation:** one pen at a time, up to 16 touches, and no finger input during pen
strokes. A second pen waits until the first lifts.

The fix to follow is to read the pen and touch devices directly in the shell, bypassing the
Wayland tablet path and Chromium's touch limit for native drawing surfaces. It needs an ADR, and
web widgets such as Excalidraw would still be limited (see section 15).

### 7.4 Tools

- **Guest Wi-Fi QR:** read the guest SSID and credentials from Skyhold settings and render them as a QR code. The system must not infer or read credentials from the device's current network. In v1 the administrator enters them on the admin remote's **Wi-Fi** page or in `config.jsonc`; no automatic populate source is defined. The password is a credential (`hub:wifi`), never in `config.jsonc` or in shared state. **Apps › Wi-Fi**, offered once a network is set, opens a popup with the code, the network name and, small beneath it, the password, which is hidden until **Show password** is tapped. The **Wi-Fi** button, beside **Clean the screen**, does not name the network. It fetches the password with the UI-only `wifi.reveal` command and forgets it on closing. Neither needs the settings PIN, because showing it to guests is the purpose. The QR encoder is in-house (`apps/ui/src/wifi/qr.ts`).
- **Backup/restore:** export settings, layouts, plugin instances and (encrypted) credentials to a file; restore through the admin remote ([ADR-031](adr/ADR-031-admin-remote.md)), which keeps a safety copy that can be undone. Web widget session partitions (cookies and site data, including signed-in accounts) are not backed up, so each web widget account signs in again after a restore ([ADR-014](adr/ADR-014-credential-storage.md#web-widget-sessions)).
- **Setup wizard and health checklist:** on a new appliance the panel offers setup: language and time zone, mounting height (section 8), the Master and Alarms volumes, layout, and the optional settings PIN. It saves as it goes, can be put off until the next start, and runs again from **Settings › System**. The broker, Home Assistant, plugin instances, credentials and restoring a backup are set up on the admin remote, so that service addresses and credentials stay off the panel.
- **Admin remote:** a browser console for the administrator on the LAN, for configuration, credentials, updates, logs, health, the settings PIN, backups and restore ([design](architecture/admin-remote.md), [ADR-031](adr/ADR-031-admin-remote.md)). It stays off until the administrator puts an initial password in `secrets.env`, signs in with a username and password that must change on first use, and uses HTTPS or a TLS-terminating proxy. The panel cannot change it, and shows its read-only state only under **Settings › System › Advanced › Admin remote**.

## 8. UI and design

- **Tokens:** CSS custom properties for colour, spacing, radius, type scale, elevation and motion in `packages/ui-kit`, also injected into T2 widgets and published in the SDK.
- **Sizing (starting values, tune on the panel):** minimum hit target 64 CSS px (about 4 cm on the 55-inch panel), with at least 16 px between adjacent targets to limit mis-taps from wet fingers and neighbouring users. Body text at least 24 px for arm's-length widgets; widget headings 48 px or more; the clock and finished timers 160 px or more, because a 48 px heading is borderline from 3 m.
- **Primitives (in-house):** button, toggle, slider, tabs, choice, chip (choose any of several; a long group scrolls, none are hidden), card, dialog, list/select, progress, toast, on-screen keyboard. Every button looks the same: a filled rectangle with a border and a hard bottom edge that it presses into, never a pill or chip. Media play and pause, and paging arrows, are the same button drawn as a circle. The one exception is the ambient timers element and the list of all timers, whose buttons are flat, tinted rounded rectangles that shrink slightly when pressed (outlined in high contrast). Tabs are a strip with the current tab underlined (in an app's navigation column, a stack with the current tab marked at its edge), and switch between panels only. Picking one of a few values (language, theme, a calendar view) is a choice: a row of buttons with the chosen one filled and ticked. Pills are kept for read-only badges and the toggle track. Close and Remove are labelled, not a bare ✕, except in a short frame's rail of icon buttons. Consider a headless library (for example Reka UI) only if dialog, select or focus handling prove costly.
- **Theming:** light, dark and automatic by time; high-contrast and reduced-motion variants. A special theme goes over the theme, in the hub's time zone, for a range of days the admin sets on the admin remote or every year around an occasion: so many days before and after Christmas Day, Easter Sunday (Western, worked out for each year) or a fixed day. One set for a range shows over a yearly one that is on only when the admin marks it to override them; otherwise it fills the days between. Where yearly ones meet, the one with fewer days shows (Christmas within winter). The looks are a seasonal one (Christmas, winter, Easter, spring, summer or autumn) or one for any time of year (space, fantasy, medieval, steampunk or cyberpunk). It changes surfaces, the dock and buttons only, never the colours that carry meaning (accent, shared, danger, ok), and is not shown with high contrast. Unless the admin turns them off, each look adds decorations: a trim along the dock's top edge, within the layout's margin and the dock's padding, and a few shapes drifting behind the layout. The Christmas and Easter looks, for Christian festivals, also frame the screen within the layout's top and side margins (hidden in edit mode, where those margins hold the zone rail and grips), drift more shapes, and include Christian symbols: the Star of Bethlehem and angels at Christmas, the cross and the dove at Easter. Shapes drift at their own speeds, nearer (bigger) ones faster, and flutter as they go. Each look also stands still scenery, faint, at the bottom corners: a Christmas tree and the nativity (Christmas), a snowman and a snowy pine (winter), three crosses on a hill and the empty tomb (Easter), tulips and a blossom tree (spring), palm trees (summer), a tree turning with a harvest sheaf (autumn), a rocket on its pad and a ringed planet (space), a wizard's tower and crystals (fantasy), a castle and a tournament tent (medieval), a boiler and an airship (steampunk), and a city at night with a neon sign (cyberpunk). Scenery is the one decoration allowed over a widget: over glance elements only, behind every opened app, and never taking a touch. They cannot be touched and never cover a widget; only transform and opacity move, slowly; they stand still with reduced motion, and stop only while software dimming covers the screen in black (a display turned off by the platform draws no frames anyway). Avoid heavy blur and large shadows (GPU cost on Pi-class hardware).
- **Interaction:** minimum taps, no hidden gestures (every gesture also has a visible control), undo over confirm, big obvious close controls. Pen versus finger is distinguished with Pointer Events (`pointerType`). Outside drawing surfaces the pen acts as a finger, and its eraser end does nothing.
- **Settings PIN:** optional and off by default. When set, it gates the panel's settings, layout editing and any provider action whose policy requires it (section 4.1). While it locks settings, every tab shows only **Unlock settings**, except Status (section 9) and the sound levels under General, which stay in view so anyone can see how loud each kind of sound is; changing Master, Alarms or Notifications there asks for the PIN. It is a gate, not a profile: everyone who knows it gets the same access. Store only a salted hash, back off after repeated wrong entries, and reset a forgotten PIN from the host machine. The admin remote can also set, change or remove the PIN ([ADR-031](adr/ADR-031-admin-remote.md)). Never over MQTT or from a plugin.
- **Whiteboard:** v1 has the native Draw app (a drawing surface; pen, finger and eraser end). vx: locally hosted Excalidraw on a separate server in a persistent-partition web widget; check pen eraser-end handling (S6). The server URL is configured in settings, and credentials or sharing behaviour remain the responsibility of that server. Annotate-anywhere (vx) uses the overlay view and captures each view with `capturePage()` rather than OS screen capture.
- **i18n:** `vue-i18n`, ICU-style messages, files at `locales/<bcp47>/<namespace>.json`, en-GB default with a fallback chain. No string concatenation; plurals through `Intl.PluralRules`; dates, times and relative times through Temporal and `Intl` with the configured IANA time zone (default `Europe/London`); metric units; logical CSS properties so RTL works later; keyboard layouts are locale data.

**Reach zones.** A display is a physical object hung at one height and used by people of very
different heights; the layout is designed for that object
([ADR-015](adr/ADR-015-band-layout-and-reach-zones.md)). Zones are physical heights above the
floor, mapped onto the canvas from the recorded mounting (the height of the top edge and of the
active area). For the reference panel in portrait (about 68 cm wide and 121 cm tall), mounted so
that the shortest regular adult user (about 160 cm, 5 ft 3 in) can just reach the top at a full
stretch, the top edge is about 200 cm above the floor and the bottom edge about 79 cm; at about
15.9 CSS px per cm the zones are:

| Zone    | Height above floor | Canvas (CSS px from top) | Who reaches it                                         | Use                                                                                                                                                       |
| ------- | ------------------ | ------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stretch | about 180–200 cm   | 0–320                    | Shorter adults only at a stretch                       | Read-only glance content (clock, date, weather). No control may exist only here (one exception, a setting of the element: the weather pages, section 8.1) |
| Adult   | about 115–180 cm   | 320–1350                 | Adults comfortably; children mostly not                | Widgets adults use, protected confirmations, settings                                                                                                     |
| Shared  | about 79–115 cm    | 1350–1920                | Everyone, including a child about 1 m tall, arm raised | The dock; every dismiss, stop and close control for notifications and alarms; widgets opened from here                                                    |

The setup wizard records the actual height of the top edge above the floor and of the active area,
and the zone boundaries are computed from them, so other mountings, sizes and shapes get their own
zones. Until they are recorded on a display of another shape, the hub assumes a 55-inch panel of
that shape hung so that the stretch zone takes the same share of it as on the reference panel. An
average adult's eyes are about 162 cm above the floor, so the stretch zone starts at 180 cm. A
computed zone is never smaller than its minimum, however the panel hangs: the shared zone holds
the dock and 320 px, the stretch zone 200 px (the glance elements) and the adult zone 600 px (a
widget with its keyboard). Where the canvas cannot hold all three, the adult zone gives way
first, then the stretch zone; the shared zone never does. When the layouts do not fit the computed zones, the height can still be recorded and the
zones kept as they are. A change is refused only for layouts it stops fitting: a layout that does
not fit the zones already in effect (for example the shipped one on a small or landscape display)
blocks nothing, and is drawn smaller until rearranged. **Settings › Display › Reach zones** can instead set the two boundaries by hand
on a preview of the panel, with each boundary's height above the floor shown. The shared zone
must hold at least the dock plus 320 px; smaller stretch and adult zones than recommended are
allowed with a note. The rules attached to each zone stay the same, and zones apply to every
layout ([ADR-024](adr/ADR-024-configurable-ambient-layout.md)). The dock's **Home** button is
always in the shared zone, so anyone can leave any screen.

### 8.1 Ambient view

The ambient view is the default home screen: everything a family member needs at a glance from
across the kitchen, with no taps. It is a saved layout like any other (section 4.2), shipped as
the default layout template, and it is not a separate screen type. It ships with the four bands
shown below. In edit mode users add, remove and resize bands and slots, and place, move and
remove elements; **Reset to default** restores
the default layout: the one the administrator set on the admin remote, else the shipped template
([ADR-024](adr/ADR-024-configurable-ambient-layout.md)). Each element
declares the zones it is recommended for and its minimum size; an element set to scroll may be
smaller, and returns to its top on each return to the ambient view. Placement is the user's choice:
edit mode lights up the zones that suit an element and dims the others while it is being
placed, and marks an element elsewhere with a warning sign, with the reason when it is tapped or
dragged there, but allows it. Wherever the timers and now-playing elements are placed, their controls stay in reach:
the dock shows them when the layout does not (section 4.3).

Content, made of T1 widgets bound to capabilities:

| Element     | Shows                                                                                                                                                                                                                                                                                                                                                  | Source                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Clock       | Time and date, large, in the configured locale and time zone                                                                                                                                                                                                                                                                                           | Core                                                  |
| Weather     | Current conditions and temperature, today's high and low, the next hours that fit the width (beside the current conditions when the element is short and wide). A second page has as many coming days as fit: swipe (it goes round) or press the dots. The element's settings choose the default page, which it goes back to after 3 minutes untouched | `weather.current`, `weather.forecast`                 |
| Calendar    | Today and the next few days as a short agenda                                                                                                                                                                                                                                                                                                          | `calendar.events`                                     |
| Commute     | A carousel of travel times (slower than usual is said in words), line status and live departures, each page from the sources its app chooses ([ADR-034](adr/ADR-034-commute-pages-and-departures.md))                                                                                                                                                  | `travel.time`, `transit.status`, `transit.departures` |
| Timers      | Running timers with time remaining, and the next alarm. Finished timers show Done                                                                                                                                                                                                                                                                      | Core timers                                           |
| Now playing | Artwork, title, position (drag to seek), previous, play/pause and next where the source accepts them, volume with a mute for the hub's own, for the media session, or for a speaker group or room player playing here (section 4.6)                                                                                                                    | Core media session, `media.players`                   |
| Lights      | One switch per room, from the provider's room groups; opening a room shows its lights, with brightness, warmth and colour where they support it. Groups that span rooms are listed as multi-room, and open to their lights by room                                                                                                                     | `entities`                                            |
| Lists       | The chosen shopping and to-do lists, one at a time (section 8.4)                                                                                                                                                                                                                                                                                       | `lists`                                               |
| Reminders   | The next alarms, reminders and requests (section 8.6)                                                                                                                                                                                                                                                                                                  | `reminders`                                           |
| Photos      | A slow slideshow of family photos                                                                                                                                                                                                                                                                                                                      | `photos`                                              |
| Assistant   | Who answers by voice, with their picture, and whether they listen, think or speak; then what was heard and what is said ([ADR-047](adr/ADR-047-voice-through-a-plugin.md))                                                                                                                                                                             | `assistant.presence`                                  |

Cameras are also an element: the chosen cameras, one at a time, from `camera.stream` (section 8.5).

Each weather element has a setting for whether its pages turn by swipe and dots, in any zone, on by
default. Off, it shows only its default page, with no dots.
Turning only changes what is glanced at, so it is allowed in the stretch zone, which is otherwise
read-only.

Starting layout for the 1080x1920 portrait canvas, as bands in reach zones (other shapes use the
same bands, scaled to their zones):

```text
+--------------------------------------------+   stretch zone (read-only)
|  07:42                                     |  clock, largest type
|  Saturday 21 November             Isabeau  |  who answers by voice
|  12°C light rain      H 14°  L 8°  ~~~~~~  |  weather and next hours
+--------------------------------------------+   adult zone
|                                            |
|              family photos                 |
|                                            |
+----------------------+---------------------+
|  Today               |  Commute            |
|  08:30 Swimming      |  Work    24 min     |
|  17:00 Dentist       |    6 min slower     |
|  Tomorrow            |  School   9 min     |
|  All day  Bin day    |                     |
+----------------------+---------------------+   shared zone
|  Pasta 04:12   Eggs 00:45  |  Now playing  |  collapses when empty
+--------------------------------------------+
| Home | Timer | Resume | launcher | Apps(2) |  dock
+--------------------------------------------+
```

Behaviour:

- Tapping an element opens its full widget (for example the calendar's agenda view).
- Tapping now playing, here or in the dock, goes to the app that is playing: where it is when it
  is open, else in the adult zone. Where apps have different sources, such as two
  music providers or each person's books, it opens only the app mapped to the source playing, and
  nothing when there is none. An audio cast opens the app of the provider streaming it, whichever
  plugin that is, and nothing when it comes from anywhere else.
- The display returns to the ambient view when idle, unless a widget holds the view (section
  4.7). Running media and timers continue, and web widgets follow the normal lifecycle rules
  (section 4.2).
- The timers element is shown by default, even with no timers; a user may move or remove it. With no timers it offers one-tap starts: the most recently
  used timer, with its label (“Pasta 9 min”), then every preset, and **Custom…**, which opens
  the number pad directly. The timers core remembers recent timers across restarts. Paused audio leaves Now playing
  after two hours, or at once with its **Clear** button, shown while paused (its place is kept while playing, so the other controls never move); that ends it: its
  source keeps the place, and the hub stops tracking it (ADR-021). Play and pause from Home Assistant reach paused media only for
  the admin's **Remote resume** time, an hour by default (ADR-021). Now playing hides when nothing
  plays, and the timers element then takes the band's full width. A finished timer shows Done
  in its place, as described in section 8.2. In a slot too small for every starter, they swipe
  sideways and **Custom…** stays in view.
- The Commute element turns between its pages: travel times, line status and live departures
  ([ADR-034](adr/ADR-034-commute-pages-and-departures.md)). Its settings turn each page on or off, turn
  the carousel off, and choose the page shown, which is then the only one. Its app, set up on the admin
  remote, says which sources and items each page uses.
- Line status shows the chosen lines in a fixed order, each with its colour beside its name and its
  status in words ("Good service", "Minor delays", "Not running" outside operating hours). Disruptions
  are highlighted, and are never shown by colour alone. A line closed outside its operating hours is
  not a disruption.
- Live departures show each chosen board's next trains, with delays and cancellations in words. Credits
  that providers require are in **Settings › System › Data credits**, not on the element.
- A slower-than-usual commute is stated in words (“6 min slower”), not shown only by colour or
  a bare number.
- While the voice assistant is asked and answers, a card shows what was heard and what is said, large enough
  to be read from about 3 m ([ADR-047](adr/ADR-047-voice-through-a-plugin.md)). It lies over the Assistant element
  and whatever stands beside it only to be read, such as the clock and the weather. In a layout without
  the element it lies over the status strip. Where neither has the room, as above an expanded app, the dock
  has it. It never covers an app. A reply that does not fit moves along as it is spoken. The words go a few
  seconds after it, and at once when nothing is said. They are never saved, logged or sent anywhere. The admin
  remote can keep them off the panel, which leaves who answers.
- An element whose capability has no provider is hidden. An element whose provider is degraded
  shows last-known data with its age (section 9).
- Readability from about 3 m comes first. The clock and timers use the largest type scale, and
  nothing in the ambient view needs reading at body-text size to be useful.
- The ambient view dims with the theme at night, and the display power rules in section 4.7 apply.

### 8.2 Working layout

Opening an app from the ambient view does not change the layout ([ADR-015](adr/ADR-015-band-layout-and-reach-zones.md)). Each app
takes its own reach zone, wherever the ambient layout's own bands meet:

- An app in the shared zone takes the whole shared zone above the dock. Every element there hides
  until it closes; the elements above compress into the height above the line.
- An app in the adult zone takes exactly the adult zone. The elements in the stretch zone stay,
  fitted above it, and those in the shared zone stay, fitted below it.
- With an app in each zone, only the stretch elements show. An app extends into a neighbouring
  zone only when nothing shows there, and read-only in a zone above its own. **Expand** covers the
  elements in every zone, but never another app. While an expanded app reaches the top of the
  panel, the compact status strip with the time and date stays above it.
- Compressed bands keep their proportions, but none goes below its minimum while others have room.
  An element that can scroll does so while it does not fit, whatever its setting. When even the
  minimums do not fit, they shrink together and the elements are drawn smaller. Nothing saved
  changes.

The **working layout** is used only when applied by name (`layout.apply`). Like the ambient view,
it is a saved layout shipped as a template, not a separate screen type. Cooking
with a recipe is the reference case:

```text
+--------------------------------------------+   stretch zone (read-only)
|  18:12  Sat 21 Nov   9° Clear   ● held     |  compact status strip
+--------------------------------------------+
|  Chicken and leek pie       Step 4 of 7    |  widget band: title and
|  Stir in the flour, then the stock ...     |  current step read from here
|- - - - - - - - - - - - - - - - - - - - - - |   adult zone
|  For this step       |  Start 12 min timer |  ingredients, timer offer
|  1 tbsp plain flour  |  Start 5 min timer  |
|  [x] [Expand]   [< Previous]  [Next step >]|  every control at adult height
+--------------------------------------------+   shared zone
|  Potatoes  Done             [Stop] [+1 min]|  finished timer, or a second
|                                            |  person's widget
+--------------------------------------------+
|  Home  Timer  Pastry 04:12  Recipes  Apps  |  dock: running timer and
|  Kitchen mix  [pause]                      |  now playing appear here
+--------------------------------------------+
```

- The clock, date and weather shrink to a compact status strip at the top of the stretch zone,
  which also shows the hold indicator (section 4.7).
- The widget in the adult zone may extend up into the rest of the stretch zone, but only for
  read-only content such as a recipe's title and current step. All of its controls, including
  close and Expand, stay in the adult zone.
- The shared band holds a second person's widget (for example Kids TV, opened into it from the
  dock) or collapses when empty. A shared-band widget grows up into the adult zone while that zone is
  empty (section 4.2).
- Running timers and now playing move into the dock, because the layout no longer shows them.
- A timer suggestion is an offer with **Start**, one for each duration in the step, in its own
  space under the step; only a person starts it, with a tap or by voice (section 4.5).

**Finished timers** show where the timer was running, so other timers stay visible: in the
ambient view's timers element, and in the dock when the layout does not show timers. Finished
timers come first, then running timers soonest to finish first, then paused ones. The first two
are shown large; a finished one shows its label, a large “Done” and how long ago it finished,
with the visual pulse described in section 4.4 alongside the sound. Every other timer is a
compact chip, and finished chips pulse too; a chip opens that timer's controls. **Stop**
dismisses a timer. **+1 min** dismisses it and starts a one-minute timer with the same label and
origin (`timer.start`). **Stop all done** dismisses every finished timer. All these controls are
in the shared zone.

The timers element never overlaps or shrinks its buttons to fit. In a wide slot its two large
timers sit side by side. In a slot too short for two rows and the chips, only the first is large
and the rest are chips; with no room for chips either, one **+n more** button lists them all. A
row too narrow for both buttons keeps Pause, and tapping the timer offers Cancel. A timer without
a label is named by its length, so several can be told apart. The list of all timers uses the same
rows, each with its own buttons.

### 8.3 Calendar widget

- **Views:** agenda (default), week, day and month, switched with one tap. Month cells are cramped
  in a 1080 px-wide portrait frame, so month is not the default. Previous, next and "today"
  controls; swipe is a shortcut for them, never the only way. The ambient element shows the view
  chosen in its own settings (**Edit layout** › the element's **Settings** › **View**, default
  agenda) for today, so two calendar elements can show different views
  ([ADR-025](adr/ADR-025-element-settings.md)); tapping it opens
  the full widget, which can show any view and keeps its view and date when minimised. In the
  month view, tapping a day opens it in the day view.
- **Ambient month view:** by default each day shows calendar markers and a count. With the
  element's **Show event titles** setting on, each event is one truncated line with its marker. One text size applies to
  the whole grid: the largest at which the busiest day fits, down to **Smallest title size**
  (default 12 px, 10–24 px); below that a day shows what fits, then "+n more". This opt-in is an
  exception to the ambient readability rule in section 8.1
  ([ADR-024](adr/ADR-024-configurable-ambient-layout.md)).
- **Read-only in v1:** events cannot be created or edited, matching the view-only source data.
  Tapping an event shows its details (title, time, location, description, calendar).
- **Calendars:** events from every `calendar.events` provider. Each calendar has its own colour
  and its own initial or icon (both configurable), so calendars can be told apart without relying
  on colour, including by children who cannot read yet. Each can be shown or hidden.
- **Dates:** week start, date and time formats come from the locale and the configured time zone
  through Temporal and `Intl`. All-day and multi-day events are supported, and today is
  highlighted. A month cell shows as many events as fit, then "+n more". A cell too short for an
  event under its date shows the day's one event beside the date, or, with several, their
  calendar markers and "+n".

### 8.4 Lists

Shopping and to-do lists bind to the provider-neutral `lists` capability, so any provider can
supply them. Examples are Mealie's shopping list or Home Assistant to-do lists. Items are
added, checked, unchecked and removed with the `lists.*` commands, UI-only in v1
([ADR-023](adr/ADR-023-list-commands.md)).

As an element in a layout, Lists is a glance: one list at a time, with its name, how many items
are left and the open items to tick.

- **Which lists:** every list (the default, including lists added later) or exactly the ones
  chosen, in the element's settings in edit mode
  ([ADR-025](adr/ADR-025-element-settings.md)). A chosen list that is not
  available is left out and returns when its provider does. A choice of none shows none.
- **Carousel:** a sideways swipe, or Previous and Next, turns to another list, and after the last
  comes the first. It also turns by itself every 15 seconds (5 to 300, or off), and waits a
  minute after a touch so it never turns under someone using it.
- **Tap:** opens the Lists app on the list shown, where items are added and removed.

### 8.5 Cameras

Cameras bind to the provider-neutral `camera.stream` capability and show the cameras its provider
is configured to publish. The pictures are stills on the media path
([ADR-019](adr/ADR-019-plugin-media-path.md)), refreshed about once a second. Stills were chosen
over live video after WebRTC and HLS were measured
([the Home Assistant plugin](plugins/home-assistant.md#live-video-measurements)), so there is no
sound and no mute control. The doorbell interrupt (section 4.4) also shows stills only; live video
is vx.

- **Element:** a glance at one camera at a time, as a carousel that works like the one in Lists:
  swipe, or Previous and Next, and by default it turns by itself every 15 seconds. Its settings
  choose every camera (the default, including ones added later) or exactly the ones chosen. Only
  the camera in view refreshes. A tap opens the Cameras app on that camera.
- **App:** one camera large, with a picture of each available camera below it to choose from.
  **Expand** (section 4.2) makes it fill the free area. It starts with the small still,
  then uses the best one the provider has (`stillHigh`, or the ordinary still). The glance and the
  pictures to choose from use only small stills (`stillSmall`) where the provider has them.
- **Never passed off as current:** a picture that has not updated for 15 seconds is dimmed and
  says when it is from. A camera without a picture says it is unavailable.
- **Display off:** nothing is fetched.

### 8.6 Reminders

Alarms and reminders, set by voice, on the panel or on a phone, and requests for later, set by voice, in a place of their own beside the calendars
([ADR-051](adr/ADR-051-alarms-and-reminders-from-the-assistant.md)). They bind to the provider-neutral
`reminders` capability. The first provider is the voice assistant's plugin. The app and the element are offered
only while the assistant keeps them for this hub.

```text
+--------------------------------------------+
|  Reminders           [ Alarm ] [ Reminder ]|
|                                            |
|  Today                                     |
|   19:00  Take the bins out                 |
|          Every Monday · Whole home         |
|   20:30  Feed the cat                      |
|          For Sam · Whole home              |
|   22:00  Turn off the lights               |
|          By Peregrine · Kitchen            |
|                                            |
|  Tomorrow                                  |
|   07:00  Alarm                             |
|          Every weekday · Bedroom           |
|   08:15  School alarm                      |
|          Every weekday · Kitchen           |
+--------------------------------------------+
```

- **What it shows:** everything that is set once, at its next time, under today, tomorrow or its day. An alarm has a
  bell beside it. Those of this room are marked.
- **Requests for later,** such as "Turn off the lights" at ten, have the assistant's mark and say who will do it. They
  are only made by voice. The assistant refuses a change that it would not understand or may not do.
- **Adding one:** what it is, the time, the day or the days of the week, the rooms, and for whom. It starts with this
  room, the next full hour, and nobody in particular. The time is typed without a colon, "730" for 7:30. An alarm can
  only be set for a room that has something to ring it.
- **Changing and cancelling:** a tap opens it with the same fields. One that repeats asks whether only the next time is
  meant, or every time. A change of its days is for every time.
- **Element:** the next ones, as many as fit. A tap opens the app.
- **The assistant away:** what is known stays, marked with its age, and cannot be changed.
- **Only to look at:** the assistant's administrator may let the panel only show them. The app then says that they are
  changed by voice or on a phone, and a notice has no buttons but the one that closes it.

## 9. Fail-soft and health

| Layer       | Failure                      | Response                                                                            |
| ----------- | ---------------------------- | ----------------------------------------------------------------------------------- |
| Widget (T1) | Render error                 | Error boundary shows an unavailable tile with retry                                 |
| Widget (T3) | Renderer crash or hang       | Reload that view only                                                               |
| Plugin      | Crash or unresponsive        | Restart with backoff, then circuit-break to `down`                                  |
| Provider    | Network or auth error        | Show last-known data with age; health `degraded`                                    |
| Provider    | Sends data that is not valid | Show last-known data with age; health `degraded` until valid data arrives (ADR-041) |
| Host config | A setting is not valid       | Use the rest; the setting's default, or the admin remote off; `degraded` (ADR-042)  |
| Core        | Event-loop lag               | Watchdog logs and raises a notice                                                   |
| Whole app   | Repeated startup crashes     | Safe mode: plugins disabled, health screen shown                                    |

A health model aggregates per-instance status for the panel's **Settings › Status** and the admin remote. Logs go to a size-capped ring buffer (the last 1000 entries, with secrets redacted), viewable on the admin remote's **Logs** page.

## 10. Performance and hardware

Targets: cold start under 30 s on the Pi 5 and the laptop; touch feedback under 100 ms;
comfortable idle memory on an 8 GB laptop with three web widgets live
([S5](spikes/S5-resource-budget.md) has the measurements). Levers: the logical canvas, a
cap of three live web views, LRU discard, one audible media source at a time
([ADR-022](adr/ADR-022-one-audible-source-and-web-media-bridge.md)), no heavy CSS effects, and GPU
flags chosen per platform adapter. A Pi 4 at 4K is expected to be tight; Pi 5 and x86 are the
reference targets.

Doorbell targets, measured from the moment the event reaches Skyhold: interrupt overlay visible
within 250 ms; first camera image within 2 s at the latest, aiming for under 1 s on average; live
video within 3 s (vx). Measure and report the
provider's own delay (for example Home Assistant and the camera) separately.

## 11. Dependencies and licensing

Runtime allowlist: Electron, Vue 3, `vue-i18n`, `mqtt.js`, `better-sqlite3`
([ADR-009](adr/ADR-009-local-persistence.md)), and per plugin `home-assistant-js-websocket` (Home
Assistant), `@rgrove/parse-xml` (UK Transit) and `htmlparser2` (Audiobookshelf). Approved for later scope: `@ghostery/adblocker`
with its filter lists (v2, [ADR-010](adr/ADR-010-web-widget-content-policy.md)) and `serialport`
(the [Dell C5522QT plugin](plugins/dell-c5522qt.md), vx). JSON Schema validation is in-house. Dev
tooling (Vite, TypeScript, Vitest, Playwright, linters, packaging) does not count.

Policy: add a dependency only when the problem is correctness-critical and non-trivial, the package
is maintained, and its transitive tree is small. Pin versions and commit the lockfile.

Record every runtime dependency, bundled binary, data set and asset in the
[dependency register](dependencies.yml) before adding it: its licence, scope, the decision that
approved it, an assessment for commercial and open-source distribution, and how it could be
replaced. `pnpm deps:report` regenerates `LICENSES.json` from the installed production
dependencies; `pnpm deps:check` (part of `pnpm lint`) fails when a direct dependency is not
approved, a non-permissive or unknown licence is unreviewed, or the report is stale.
The project is AGPL-3.0-or-later, so every runtime dependency and bundled asset must have a
licence compatible with AGPL-3.0; `pnpm deps:summary` prints the review table. The plugin SDK
(`packages/sdk`) is Apache-2.0 and depends on nothing else in the repository, so a plugin may use
any licence; plugins stay behind the SDK boundary, so a plugin's licence does not constrain the
core.

## 12. Roadmap

- **v1:** everything in this document not marked v2, vx or future. Plugins: Home Assistant,
  Mealie, Music Assistant, YouTube, Immich, DLNA cast target, Audiobookshelf and
  [UK Transit](plugins/uk-transit.md) (TfL). Progress is on [the status page](status.md); v1 is
  done when [the acceptance criteria](#16-v1-acceptance-criteria) pass on the reference panel with
  the x86 laptop ([the qualification checklist](qualification/v1.md)). Pi 5 results follow without
  blocking v1.
- **Any release:** voice and the avatar. They may ship in v1 or later, and are not needed for v1:
  no acceptance criterion depends on them. Voice uses the same command registry through the `voice`
  channel. The assistant is external and provider-neutral, reached through a plugin; speech
  recognition and intent handling run on the assistant's own host. The first is the
  [Seneschal plugin](plugins/seneschal.md), which also brings the avatar. The hub may itself be the
  microphone and speaker, for any assistant in Home Assistant and with or without a plugin
  ([ADR-048](adr/ADR-048-voice-satellite-on-the-hub.md)). With voice, or after it: timers from one
  source the administrator chooses, this hub or Home Assistant
  ([ADR-049](adr/ADR-049-one-timer-source.md)); and the assistant's alarms and reminders on the panel
  ([ADR-051](adr/ADR-051-alarms-and-reminders-from-the-assistant.md)).
- **v2:** alarm and
  notification sounds on remote speakers; UK Transit's National Rail part
  (built, inactive until configured); ad and tracker blocking for web widgets
  ([ADR-010](adr/ADR-010-web-widget-content-policy.md)); the
  [Commute investigation](plugins/commute.md) (when to leave; draft); admin-set command exposure,
  so the admin remote can open or close commands per channel, with a warning for sensitive ones
  ([ADR-037](adr/ADR-037-admin-command-exposure.md), proposed).
- **vx:** the [Jellyfin plugin](plugins/jellyfin.md) (built, experimental and off by default); the
  Excalidraw web plugin; the touch calibration wizard; palm rejection; live video in the doorbell
  interrupt and Cameras; DLNA version 3 announcements; monitor control for the Dell C5522QT over
  RS-232 and LAN ([plugin document](plugins/dell-c5522qt.md), starting with spike S8); a layout
  arranged for landscape displays; annotate-anywhere; a map of where photos were taken
  ([Immich](plugins/immich.md#places)); for the admin remote, keeping comments when the hub saves
  `config.jsonc`, and TOTP sign-in ([admin remote](architecture/admin-remote.md#future-work-vx)).
- **Future, before third-party plugins:** network enforcement (section 15), then T2 plugin
  widgets.

## 13. Hardware qualification

Hardware-dependent behaviour (kiosk session, touch, pen, GPU, display power, audio outputs) cannot
be verified on a development machine. The x86 laptop with the reference panel is the gating host.
[The v1 qualification checklist](qualification/v1.md) is run on it and maps each check to an
acceptance criterion; the Pi 5 is qualified against the same checks when available, and anything
it fails is recorded as a decision or ADR.

## 14. Risk spikes

Results are in [`spikes/`](spikes/README.md).

| ID  | Question                                                         | Result                                                                                   |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| S1  | Two people touching and typing in two web views at once          | Pass under sway; a third simultaneous user untried                                       |
| S2  | Layering over web views                                          | Pass; superseded by hiding views under renderer overlays (ADR-033)                       |
| S3  | Fullscreen inside a web widget                                   | Pass                                                                                     |
| S4  | YouTube sign-in from Electron                                    | Pass with the default user agent; partitions persist independently                       |
| S5  | Three web views plus a playing video at 4K, with plugins running | Pass for H.264 1080p/4K and VP9 1080p on the laptop; 4K VP9 fails; Pi 5 pending          |
| S6  | Touch and pen                                                    | Pass under sway ([ADR-027](adr/ADR-027-sway-kiosk-compositor.md)); limits in section 7.3 |
| S7  | DLNA discovery                                                   | Pass with a stand-in renderer (Home Assistant `dlna_dmr`, Music Assistant)               |
| S8  | Monitor control over RS-232 and LAN                              | vx, with the [Dell C5522QT plugin](plugins/dell-c5522qt.md)                              |

## 15. Open questions

| Question                                                          | Resolution guidance                                                                                                                                                                                                                                                                            | Resolve by                                   |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Two pens and 20 touches at once                                   | v1 ships with one pen and 16 touches (section 7.3): sway serialises tablet tools through one seat cursor, and Chromium binds one seat and passes on at most 16 touches ([S6](spikes/S6-touch-and-pen.md)). Planned fix: the shell reads the pen and touch devices directly for native drawing. | After v1; ADR before implementation          |
| Custom Home Assistant integration beyond MQTT discovery plus DLNA | Not required; ADR-001 rejects a custom integration. Do not reopen without the maintainer's approval.                                                                                                                                                                                           | Only if a concrete unmet requirement remains |
| Network permission enforcement for plugins                        | Electron's bundled Node.js cannot restrict plugin network access ([ADR-012](adr/ADR-012-plugin-hosting.md)). Third-party plugins stay unsupported until enforcement exists ([ADR-035](adr/ADR-035-plugin-manifest.md)).                                                                        | Revisit on each Electron major upgrade       |

## 16. v1 acceptance criteria

- Boots straight into the ambient view on the panel and the laptop with no desktop visible, and returns to it after the idle period. A widget that holds the view (an open recipe, a playing video) stays open while presence continues without touch, and after an automatic return one tap on **Resume** restores it.
- Two simultaneous users, one in the adult zone and one in the shared zone, can operate two widgets, including typing, without interference.
- A widget can be opened from the dock into either the adult or the shared zone, both by dragging its icon and by tapping it and then a target; `widget.open` over MQTT opens in the adult zone unless it requests another.
- The layout cannot be moved or resized outside edit mode, and edit mode and settings require the settings PIN when one is set.
- Every dismiss and stop control for notifications, alarms and timers, and the dock, is within the shared reach zone for the recorded mounting height.
- A cloth wiped across the panel in wipe mode does not end it.
- Forcing any plugin instance or web-widget runtime to fail leaves the rest of the system running and shows a recoverable state.
- The doorbell scenario works end to end through both configured ingress paths: a Home Assistant event received over WebSocket and an explicitly allowlisted Home Assistant MQTT client can each raise the interrupt; media pauses, the camera overlay shows, and dismissing resumes media. Duplicate delivery of one event does not create duplicate interrupts. The camera area shows a refreshed still image, never goes blank once an image has appeared, and meets the doorbell targets in section 10 that apply to v1 on the reference hardware (the laptop for v1; the Pi 5 per section 13). A doorbell during wipe mode ends wipe mode. An unanswered doorbell interrupt becomes a notice with its time and first image after the downgrade time, ends after the interrupt timeout into the notification center with an unseen badge, and media stays paused until resumed.
- A timer started on the display, including with two taps from the dock, is visible and reportable over MQTT and survives a restart.
- Every v1 command marked `mqtt` in the exposure table can be invoked over MQTT; other operations and direct drawing cannot. Protected provider actions remain pending until on-device confirmation.
- A recipe closed or replaced mid-cook reopens at the same step while its timers are running, including after a restart; a video reopens at its playback position within the day.
- Wipe mode works on the real panel.
- The display sleeps and wakes with presence through the best available control path (section 4.7).
- A timer alarm plays the chosen sound (bundled or user-added) on the configured output.
- A web widget cannot navigate outside its navigation scope, and pop-ups are blocked by default.
- Switching locale (en-GB plus one test locale) changes all UI strings, dates and keyboard layout.
- The licence report is generated with no unreviewed entries.
