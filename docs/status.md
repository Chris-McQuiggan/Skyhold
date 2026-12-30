# Status

What is built, what is not yet verified, and what is deferred. The scope of each release is in
[the design](skyhold.md#12-roadmap); hardware checks are in
[the v1 qualification checklist](qualification/v1.md).

## Built

| Area                    | What exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Core                    | State tree, events, command registry with exposure, grants and local confirmation, JSON Schema validator, band layout with reach zones and edit mode, placement, resume and hold, timers, notifications with timeouts and the notification center (ADR-038), plugin data checked and projected by one spec per capability with text normalised, refused data shown stale with the instance degraded (ADR-041), idle return and display power, media session with skipping and muting, requests by voice, cooking from the open recipe, searching and choosing from the screen by voice, what voice assistants are told, who answers and what is said, and playing more quietly meanwhile (ADR-047, ADR-048), hub player, cast session, video session, sound categories (ADR-036), photo slideshow, configured widgets and source mapping, settings PIN, wipe mode, watchdog, SQLite documents with daily snapshots ([contracts](../packages/core/README.md)) |
| MQTT                    | Bridge with status and last will, mirrored state, retained timers, events, command ingress with MQTT 5 replies, `/notify`, client identity and alarm allowlist (ADR-018), Home Assistant discovery                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Plugin host and SDK     | One Electron utility process per instance, JSON-RPC with heartbeat, backoff and circuit breaker, per-instance grants, write confinement (ADR-012), capability store, capability queries (ADR-020), media path (ADR-019), plugin commands (ADR-011), connection probes, pairing codes, connections that pin a certificate, declarative web widget plugins, the plugin manifest with `hello` bounded by it, grants from its requests, settings forms from its schema, declared network hosts and memory supervision (ADR-035)                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Renderer                | Logical canvas (short edge 1080 px, portrait or landscape), dock, tap-to-target and drag placement, widget frames, on-screen keyboard per frame, every T1 widget and element in the design, setup wizard, settings, special themes and decorations set by the admin, vue-i18n (en-GB, de-DE test locale)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Shell                   | Electron main, MessagePort bridge (ADR-016), `dev-stub` and `linux-kiosk` adapters, T3 web views (ADR-033) with the content policy (ADR-010), media bridge (ADR-022) and volume bridge (ADR-036), live view cap, credential store (ADR-014), host configuration used in part with each fallback named (ADR-042), health text in locale files, logged in English from the shipped files, plugin health reasons through the SDK, and the admin remote's own API text in the console's language (ADR-043), safe mode, alarm sounds, PipeWire output selection and media processing                                                                                                                                                                                                                                                                                                                                                                              |
| Admin remote            | Host, dispatcher, server in a supervised utility process, GUI (`apps/admin`), backup and restore, plugin sign-in, connection cards, lookups, the panel's own settings (mounting, reach zones, dock, timers, skip lengths), OS update status and reboot when needed ([implementation](architecture/admin-remote.md#implementation))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Packaging and system    | `.deb` for amd64 and arm64, signed GitHub releases, `skyhold-system` helper, updates and rollback, sway kiosk session, firewall and certificate setup (ADR-026, ADR-027, ADR-032)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Plugins (v1)            | Home Assistant, Mealie, Immich, Music Assistant, Audiobookshelf, DLNA, YouTube (declarative), UK Transit (TfL)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Plugins (built, not v1) | Jellyfin (experimental, off by default); UK Transit's National Rail part (inactive until its keys are set); [Seneschal](plugins/seneschal.md), three of its phases and part of another: apps, what plays, the volume, "stop", recipes, lists, the timers that a recipe offers, and searching music and books, by voice; and on the panel who is answering, what was heard and what is said                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Not yet verified

On the x86 reference hub, every check in [the v1 checklist](qualification/v1.md) passes except
9.32 (the guest Wi-Fi code scanned by an iPhone), which is not run for want of an iPhone and is
accepted for v1. Open problems, and fixes not yet seen on the hub, are in
[its problems table](qualification/v1.md#problems-found).

Not covered by the checklist, and checked only with fakes or not at all:

- **Notifications:** timeouts by urgency, the notification center and its badges
  ([ADR-038](adr/ADR-038-notification-timeouts-and-center.md)) are tested with fake
  time and in the renderer's tests only. Checklist 8.7 to 8.8 (the unanswered doorbell, whose
  notice now keeps the first picture rather than the last) predate them and should be run again
  on the hub. The chime of an interrupt is tested with fakes only; check 8.12 covers it.
- **Alarms:** how long they ring, ringing again, keeping the display on while they ring, and the
  sound output coming back after the display wakes
  ([ADR-044](adr/ADR-044-alarm-ringing-and-center-contents.md)) are tested with fakes
  only. Checks 6.14, 6.15 and 8.11 cover them on the hub.
- **Updates:** checking without downloading, download progress, skipping a version, and the admin
  page reloading still signed in after an install
  ([ADR-045](adr/ADR-045-updates-when-asked.md)) are tested with fakes only. Checks 12.9
  and 12.10 cover them on the hub.
- **Skipping and muting:** next, previous and mute for whatever plays on the hub are tested with fakes.
  A cast was also tried in the real shell with a stand-in phone, and YouTube's own next key in Electron,
  both on a development machine. Checks 6.16, 6.17 and 10.9 cover them on the hub.
- **Voice:** the Seneschal plugin was tried in the real shell with a real Seneschal and Home Assistant, on a
  development machine, with typed requests and with a stand-in satellite that is told what it heard. Recipes, lists
  and searching were tried with typed requests only, with a Mealie on SQLite, not PostgreSQL, and a Music Assistant
  without a streaming service. Real speech, a real satellite and the hub itself have not been tried, nor whether what
  is said can be read from across the room.
  [The voice checklist](qualification/voice.md) covers them.
- **Providers:** Jellyfin against a real server; Home Assistant to-do lists; National Rail
  boards.
- **Appliance:** plugin memory limits, which are starting figures until the hub's hourly peaks
  are in.
- **Raspberry Pi 5:** every measurement and spike run. Pi 5 results do not gate v1; anything it
  fails is recorded as a decision then.

## Known limitations in v1

- One pen at a time, up to 16 touches, and no touch while a pen is down
  ([design 7.3](skyhold.md#73-calibration-and-wipe-mode)).
- Protected devices (locks, alarm panels, covers) are not shown or usable on the panel yet. The
  core holds their non-UI requests for confirmation on the panel, which automated tests cover.
- Plugin file reads are not confined; writes are ([ADR-012](adr/ADR-012-plugin-hosting.md)).
- Plugins cannot be restricted from the network, so only bundled first-party plugins load.
- With Home Assistant's Mosquitto add-on 7.1, the broker does not enforce its access list
  ([home-assistant/addons#4721](https://github.com/home-assistant/addons/issues/4721)), so any
  broker login can raise alarms as an allowlisted user. Accepted for v1 where every broker
  login belongs to a trusted client; see
  [Broker access control](environment.md).
- 4K VP9 video does not play smoothly on the x86 reference host ([S5](spikes/S5-resource-budget.md)).
