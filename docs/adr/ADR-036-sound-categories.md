# ADR-036: Sound Categories and Per-Instance Level Adjustment

## Status

Accepted

Date: 2026-12-03

## Context

The hub plays several kinds of sound: media (casts, the hub player, the Music, Watch and Photos
players, web widgets), timers, and the doorbell and other alarms
([design 4.5 and 4.6](../skyhold.md#45-timers)). A household needs to predict how loud the
next one will be, and to change one kind without the others: turning music down for the evening
should not quieten the timer, and silencing the doorbell while a baby sleeps should not silence
the timer either.

If each source kept its own volume (a cast's set by its sender, the hub player's, the Watch
player's), the loudness of the next thing would depend on whichever sender last chose one, and
Home Assistant could not show a volume while nothing played.

Sources also differ in loudness. YouTube plays loud and Audiobookshelf books play quiet, so one
media volume that suits one is wrong for the other. The boost and limiter (design 4.5) level the
hub's media as a whole, not one source against another.

## Decision

### A master volume and three sound categories

The hub has a **master volume** and one volume per **category**, each 0 to 100 and always
present:

| Volume            | What it covers                                                                       | Changed by                             |
| ----------------- | ------------------------------------------------------------------------------------ | -------------------------------------- |
| **Master**        | Everything the hub plays: the platform output                                        | The panel only; needs the settings PIN |
| **Media**         | Casts, the hub player, the Music, Watch and Photos players, every web widget's sound | The panel, cast senders, MQTT          |
| **Alarms**        | Timers                                                                               | The panel only; needs the settings PIN |
| **Notifications** | The doorbell and other alarm notifications                                           | The panel only; needs the settings PIN |

- **One list.** The panel's Settings › General › Sound output shows the four sliders together,
  Master first, so every level that affects a sound is in one place. The list stays in view while the
  settings PIN locks the rest of Settings; moving a protected slider asks for the PIN. The dock's Now playing shows
  the Media slider. The setup wizard asks for the Master and Alarms volumes.
- **What you hear** is Master × the category, and for media also the source's level adjustment
  (below).
- **One curve.** A category's 0 to 100 is a slider position, turned into a gain on a cubic curve
  (position³), the scale `wpctl` and PulseAudio use for the master volume, so every slider in the
  list feels alike: 50 is about −18 dB. The level adjustment is a plain multiplier on that gain.
- **Media is one level for all of media.** A cast sender's volume control, a widget's volume
  slider, the hub player and Home Assistant all read and set the same Media volume. No source
  keeps a volume of its own. A mute is the playing session's own (a sender's mute, a widget's mute
  button), because it is a moment's choice, not a level.
- **Any category can be 0.** A household may silence Notifications while a baby sleeps, or
  Alarms for the evening. A silenced timer or doorbell still shows on screen, so nothing is
  missed. Turning one category down never changes another.
- **Remote speakers have their own volume.** `media.volume` always names a `player`
  ([ADR-021](ADR-021-media-players-and-commands.md)) and sets that speaker's own volume.
- **Defaults.** Each category starts at 100.

### Per-instance level adjustment

Each plugin instance that plays media on the hub has a **level adjustment**, set on the admin
remote's instance page and stored on the instance in `config.jsonc` as `"level"`: a percentage
from 25 to 200, default 100. It is not a volume: it evens out sources, so that at the same Media
volume YouTube (set to, say, 60) and Audiobookshelf (say 160) sound about as loud as each other.
It never shows on the panel.

- The source's instance is the one that owns what plays: the web widget's instance (each YouTube
  instance separately), the instance a hub player item comes from (its id's prefix), the Watch
  item's or the Photos video's library instance, and the cast target's instance for a cast (DLNA).
- Like the rest of an instance's configuration it is in backups. The category volumes and the
  master volume are not: they belong to this host and its room.

### How a sound's loudness is set

- **Master** is the platform output volume (PipeWire, through the platform adapter).
- **The hub's own media** (casts, hub player, Media, Watch and Photos players) plays through the
  media Web Audio graph ([`mediaSound.ts`](../../apps/ui/src/mediaSound.ts)). Each element gets a
  gain of Media volume × its instance's level adjustment, then the boost and limiter. An element
  that cannot join the graph uses `volume`, with the product clamped to 1.
- **Web widgets** are media, whether or not their declaration sets `media: true`. They set their
  own volume inside a ceiling the hub sets, as an operating system sets a browser's volume and a
  page's player uses 0 to 100 within it. The **volume bridge** routes the playing element through
  a gain node of its own (Web Audio in the shell's isolated world, which shares the page's DOM)
  set to Media volume × the instance's level adjustment, with a limiter when that is above 1. The
  bridge never touches the element's `volume`, so the page's own slider and mute keep working
  within the ceiling.
  - If the element cannot be routed (the page already routed it, or its media is cross-origin
    without CORS, which Web Audio would play as silence), the bridge sets the element's `volume`
    to the ceiling, clamped to 1, instead. The page's own slider is then overridden while it
    plays, and a level above 100 is not applied.
  - If the bridge reaches no media element (the sound comes from a cross-origin frame, or the
    bridge fails), the shell keeps the view muted, because its loudness cannot be held to the
    Media volume.
  - In either fallback the bridge reports it, and the admin remote's instance page says which
    control is not applied.
- **Alarms and Notifications** play in the renderer at their category volume. The boost and
  limiter do not apply to them.
- **Maximum cast volume** is on the admin remote and caps the Media volume that a cast sender can
  set. A sender asking for more gets the cap, and the panel can go higher.

### The volume bridge

The volume bridge is the volume part of the media bridge
([ADR-022](ADR-022-one-audible-source-and-web-media-bridge.md)), with the same isolated world,
fixed shell-owned script and rule that nothing from the page is trusted as a command. It differs
from the rest of the media bridge in two ways:

- **It changes the page's sound**, through its gain node or, as a fallback, the element's
  `volume`; the rest of the bridge only reads and controls playback.
- **It runs for every web widget**, injected when the view first becomes audible (Electron's
  `audio-state-changed`), while reading metadata, pausing and seeking are opt-in with
  `media: true`. Otherwise a web widget without the opt-in would ignore the Media volume.
  Being heard is too late on its own: a page would start at its own volume until the bridge
  reached it. So a small guard is installed in the same world when each document is ready. Until
  the bridge routes an element, the guard holds its `volume` to the ceiling as it starts to play
  and whenever the page raises it, and the bridge's gain starts at the ceiling rather than fading
  down from full.

### Commands and channels

- **`audio.volume { level, category }` sets every hub volume.** `category` is required: `master`,
  `media`, `alarms` or `notifications`. A caller always names the volume it changes, so nothing
  sets Master by leaving the category out. Every slider on the panel, the Now playing slider and
  each widget's volume slider use it.
- **Its exposure is `ui`, `mqtt`, with MQTT limited to `media`.** The handler refuses any other
  category from a non-UI channel, as `media.volume` refuses remote speakers from MQTT (DLNA D3).
  The exposure table lists the command with that limit.
- **The settings PIN follows the category**: Master, Alarms and Notifications need it when one is
  set; Media does not, so a widget's media slider works without it. The PIN's list of protected
  commands checks the arguments for this.
- **Dismissing never needs the PIN.** Silencing a ringing timer, the doorbell or a notification
  stops that sound without the PIN and without changing any volume.
- **`media.volume` is for remote speakers only.** `player` is required and its exposure is `ui`;
  it sets that speaker's own volume and mute
  ([ADR-021](ADR-021-media-players-and-commands.md)). The hub's Media volume is not set through
  it.
- These are part of the v1 exposure table
  ([design 4.1](../skyhold.md#41-state-and-commands)).
- The Home Assistant Volume number is the Media volume and is always known. There are no entities
  for Alarms or Notifications, because they are panel-only.
- DLNA RenderingControl `GetVolume` and `SetVolume` read and set the Media volume, within the cap.

### State

- The category volumes live in the `audio-output` document beside the output choice and the
  master volume, published at `settings.audio` as `volumes: { media, alarms, notifications }`
  next to the master volume. Like the master volume, they are not in backups.
- `media.cast`, `media.hubPlayer` and `media.video` have no volume of their own; renderers read
  the Media volume and the source's level adjustment.

## Consequences

### Benefits

- Every level that affects a sound is on one list, always visible, and the Media level is the
  same number on the panel, a phone's cast controls and Home Assistant.
- Turning music down does not quieten the timer, and Notifications can be silenced on their own
  without touching Alarms or Master.
- Master is only changed on purpose: `audio.volume` has no default category.
- Every web widget sits behind the Media volume, and pages keep their own volume control within
  the hub's ceiling.
- Sources are evened out once, by the administrator, instead of by hand each time something plays.

### Costs

- An automation that sets the volume over MQTT changes the hub's Media volume for everything that
  plays next, not only the current session: lowering it for one cast lowers all media.
- The command registry checks exposure per command, so the MQTT limit and the PIN's per-category
  rule are checks inside `audio.volume` rather than entries the registry enforces alone.
- A timer or doorbell set to 0 is silent; the household relies on the screen for it.
- The shell routes a page's media element through Web Audio, and the volume bridge runs in every
  web widget, not only opted-in ones. Pages whose media cannot be routed lose their own slider
  while playing; a web widget whose sound the bridge cannot reach plays muted.
- Two levels multiply (Master and a category), though both are on one list; this was preferred
  to hiding the output volume on the admin remote.

## Alternatives Considered

### No master volume, with the output level on the admin remote

Closest to a phone, with one level per sound. But the output level would be off the panel, and
if it were set low there no panel slider could make the hub louder. A Master slider at the top of
the same list keeps every level visible together.

### A volume per source

Each cast, the hub player and each player keeping its own volume means the next thing's loudness
depends on the last sender, and Home Assistant cannot show a volume while nothing plays.

### Set the web page's element volume directly

Simpler, but it overrides the page's own volume control and fights the page whenever it changes
the volume. The gain node sets a ceiling and leaves the page its own control within it.

### Per-app volumes on the panel

A slider for each app makes the household manage what is a one-off calibration. The level
adjustment does the calibration once, on the admin remote.

### Automatic loudness normalisation (measured LUFS per stream)

Would even out sources without configuration, but needs analysis of each stream in the renderer
and in every web page, and changes loudness during playback. It can be added later on top of the
level adjustment.

### Per-stream platform volume (PipeWire)

Electron does not say which platform audio stream belongs to which view or element, so the
platform cannot reliably set a volume per source.
