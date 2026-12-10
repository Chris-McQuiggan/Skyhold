# ADR-022: One Audible Media Source, and a Media Bridge for Web Widgets

## Status

Accepted

Date: 2026-11-23

## Context

The hub can play media from several places at once: web widgets (YouTube, YouTube Kids,
Jellyfin), native widgets (Immich videos in the Photos widget, the Media widget) and casts to the
DLNA renderer. Two soundtracks from one panel are unusable, but several videos on screen are
fine: the ambient slideshow plays live photos and short clips muted while someone watches
YouTube, and a child's video can play muted next to another.

The core's media session (design 4.6) is fed by "whichever widget or cast source is playing", and
an interrupt such as the doorbell pauses media and resumes it on dismiss (design 4.4). Native
widgets and the DLNA renderer can report and control their playback directly. A T3 web widget is
a third-party page in its own `WebContentsView` with no preload ([ADR-010](ADR-010-web-widget-content-policy.md)),
so without help the shell can see only whether the view is audible, not what is playing, and cannot
pause it. The audio rule applies to every media source, not just video widgets
([YouTube plugin](../plugins/youtube.md), D5 and D6).

## Decision

### One audible source at a time

- A media source is **audible** while it is playing with sound: not paused, not muted and volume
  above zero. Muted playback is not audible.
- At most one source is audible at a time, across every kind: T1 and T2 widgets, T3 web widgets
  and cast sources. Any number may play muted.
- When a source becomes audible (starts playing with sound, or is unmuted while playing), the
  previously audible source is **paused**, not muted, so nothing is missed. Newest wins. The
  paused widget shows a short note naming what paused it, and resumes only when someone presses
  play there.
- If a source cannot be paused (a web page with no media element the bridge can reach), the shell
  mutes its view instead, and unmutes it when that widget is next used.
- The media session follows the audible source. When none is audible, it shows the most recently
  paused one. Media commands that name no player follow the same rule: a web page that
  played last, then was paused, takes them before a source paused earlier, so a remote pause and
  play resumes the video rather than an older book.
- Speakers elsewhere in the house (`media.players`, [ADR-021](ADR-021-media-players-and-commands.md))
  are not hub sources and are unaffected. Music the hub itself plays through DLNA is a hub source.
- Interrupts pause the audible source and resume it on dismiss (design 4.4). Muted playback
  continues during an interrupt. A web page counts as audible here when the media bridge sees its
  media playing, even if Electron does not report the view as audible, as with one in the
  background.
- This replaces design 10's "one playing video at a time" lever with "one audible source at a
  time"; the number of live web views stays capped at three.

### Web widget media bridge

- The shell detects audibility for every T3 view from Electron's `audio-state-changed` event,
  which needs no script in the page.
- To pause, resume, seek and read what is playing, the shell runs a small, fixed bridge script in
  an **isolated world** of the view's main frame (`executeJavaScriptInIsolatedWorld`), only for
  web widget declarations that opt in with `media: true`. It is shell code, not plugin code; a
  plugin cannot supply or change it.
- The bridge reads the page's Media Session metadata (title, artist, artwork) where the page sets
  it, and the state and position of the playing `<video>` or `<audio>` element. An element that
  is muted and has never been heard (a muted autoplay preview or advert in a feed) does not count
  as playing; one muted with the page's own button after it was heard still does. It can pause,
  play and seek that element, and hold its loudness ([ADR-036](ADR-036-sound-categories.md)). It does nothing else: no network, no storage, no access to page
  scripts' variables, and no messages from the page are trusted as commands.
- Artwork URLs the page reports are not loaded by the renderer directly. Now playing shows the
  widget's icon unless the artwork can be fetched through the shell under the widget's own
  partition and served on the media path ([ADR-019](ADR-019-plugin-media-path.md)).
- The bridge also supplies the playback position for the widget's resume snapshot (design 4.2),
  combined with the declaration's URL time parameter where one exists (for example YouTube's
  `t`).
- If the bridge finds no media element or fails, the widget falls back to audibility alone: it
  still holds the view while audible and is muted rather than paused by the audio rule and by
  interrupts.
- **Volume** ([ADR-036](ADR-036-sound-categories.md)). The bridge's volume part runs in every web widget once it plays sound,
  whether or not its declaration sets `media: true`. It routes each media element through a gain
  node of its own, set to the hub's Media volume times the instance's level adjustment, so the
  page's own slider and mute work within that ceiling. An element it cannot route has its
  `volume` set to the ceiling instead, and a page with no media element it can reach is muted.
  Reading what plays, pausing and seeking stay opt-in.

## Consequences

### Benefits

- One rule for every source: a new widget or cast target cannot talk over another.
- Silent video keeps playing where it adds to the screen, such as the ambient slideshow.
- Web video joins Now playing and the doorbell pause like native media, without per-provider code.

### Costs

- The shell runs its own script inside third-party pages, which ADR-010 avoided except for
  cosmetic filtering. It is confined to an isolated world, opt-in per declaration, and fixed.
- Pages change. If a site renders video in a way the bridge cannot reach, that widget degrades to
  mute-only control until the bridge is adjusted.
- Decoding several muted videos costs CPU and GPU on the Pi 5; spike S5 measures three web views
  plus one playing video, and should add a muted second video.

## Alternatives Considered

### One playing video at a time

Muted videos, such as Immich clips in the slideshow, should keep playing alongside another
source.

### Mute the older source instead of pausing it

Simpler for web pages, but a muted video keeps running, so a child's programme would carry on
unheard. Muting is kept only as the fallback for sources that cannot be paused.

### A preload script in every web widget

Would give the bridge earlier access, but a preload runs for every page load in the view and
widens ADR-010's no-preload default. Isolated-world injection from the main process is enough to
read and control a media element.

### Per-provider bridges in plugins

Rejected: web widgets run no plugin code (ADR-012), and giving plugins a script in the page would
break that boundary.
