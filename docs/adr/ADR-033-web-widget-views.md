# ADR-033: Web Widget Views Placed Through the Core, Hidden Under Renderer Overlays

## Status

Accepted

Date: 2026-11-26

## Context

T3 web widgets (design 4.2) are third-party pages in their own `WebContentsView` and session
partition, under the content policy of [ADR-010](ADR-010-web-widget-content-policy.md) and the
media bridge of [ADR-022](ADR-022-one-audible-source-and-web-media-bridge.md). Needed: a way to
carry each frame's rectangle from the renderer to the shell (which owns the views); a way for
renderer overlays (dialogs, placement targets, notifications, the doorbell, wipe mode, the PIN pad)
to stay visible and reachable, since a `WebContentsView` draws above the UI view; and a way for
plugins to declare web widgets, including plugins that are nothing but web widgets.

## Decision

### Declaring web widgets

1. **In `hello`** (`webWidgets`, SDK `WebWidgetDecl`): a key, name, icon, start URL, a `domain` or
   `locked` scope (never `open`), and options (below). The plugin derives them from the instance's
   settings and cannot change the scope afterwards. The core keeps only well-formed declarations
   whose start URL is inside the scope (`sanitizeWebWidgets`). Each becomes a launchable widget type
   `web-<instanceId>-<key>`.
2. **Declarative plugins.** A bundled plugin may be its manifest alone: its entry is its
   `package.json`, whose `skyhold.webWidgets` lists the declarations. The shell answers `hello`,
   `heartbeat` and `shutdown` from that data and refuses everything else; nothing of the plugin
   runs. Each instance offers one declaration, chosen by its `declaration` setting (first by
   default), and may override `name`, `icon`, `zoom` and add `extraOrigins` (`https:` only) to a
   `locked` scope. The first declaration an instance starts with is recorded in `declarative.json`
   in its data directory; settings that later name another are refused, so a children's instance
   cannot become a wider one. If the record cannot be written, the instance does not start.
3. **Declaration options:**
   - `zoom` (0.25–3) on top of the canvas scale; `minWidth` (320–4000 CSS px): the shell lowers
     the zoom just enough that the page is never narrower.
   - `media` (use the media bridge), hold while open, resume window.
   - `position: { param, paths? }` (with `media`): the core writes the seconds played into the
     snapshot URL as `param`, only when they move by 10 s or more.
   - `maxVideoHeight` (144–4320): the shell's fixed resolution cap
     ([ADR-010](ADR-010-web-widget-content-policy.md)).
   - `mobileSite`: the page has a mobile site that works when told it is a phone. An instance
     opts in with `mobileSite: true` (the admin remote adds `false` so the choice is visible). The
     shell then sends an Android user agent that keeps the `Electron` and `Chrome` tokens, and the
     matching client hints. The user agent never changes otherwise, and never hides Electron. No
     bundled declaration offers it: `m.youtube.com` did not render correctly in the widget.

### Placement

4. **Through core state.** The core publishes `widgets.web`: one entry per open web widget with its
   partition (`persist:<instanceId>`), the URL to load (the resume snapshot's page, else the start
   URL), its scope, a frame and pending navigation actions. The renderer reports frames with the
   UI-only `web.frame` command. The shell keeps one view per entry at that frame and reports what it
   sees (page, title, audibility, `canGoBack`/`canGoForward`, blocked navigation, crashes); the core
   publishes `widgets.webStatus`, keeps the page as the resume snapshot, holds the view and applies
   the one-audible-source rule.
5. **Hidden, not overlaid.** The renderer reports no frame while anything of its own overlaps the
   widget (an element marked `data-covers-web`, any dialog), during edit mode, and after a crash;
   the shell hides the view. A notification hides a web widget only where they overlap.
6. **Back and Forward** on every web widget's frame bar move in the page's history (UI-only
   `web.navigate`). Blocked navigations never enter the history, so Back cannot leave the scope. **Reload page**
   (`web.navigate` with `reload`) loads the page again in place: a page that shows its own offline
   copy never fails a load, so the hub cannot reload it by itself when the internet returns.

### Lifecycle

7. **Views while open, or while playing.** A view exists while its widget is open. A kept
   (minimised or replaced) web widget keeps its hidden view while its media plays (audible, or
   reported playing within 30 s of last being audible), and for 10 minutes after the core or Now
   playing paused it. **Close**, **Stop**, a pause the page made itself, or that time ending closes
   the view; the widget stays kept and resumes by reloading its page. A background view is not
   throttled, never holds the display (design 4.7), and still follows the audio rule and the
   doorbell.
8. **Live view cap** (design 10, default three, `webViews` in `config.jsonc`): over it, the least
   recently used open page that is not playing gives up its view until touched.
9. **Now playing.** The core publishes `media.web`: the playing (else paused-by-the-hub) web widget
   with its app, the page's Media Session title and artist, state and whether it is in the
   background. Now playing and the dock act on it with the UI-only `web.media`; `media.play`,
   `pause` and `stop` without a player reach it when no other hub source is active.
10. **Typing:** the frame's on-screen keyboard types into the view through a fixed isolated-world
    script that sees which element has focus, never what it holds
    ([core contracts](../../packages/core/README.md#typing-into-web-widgets)).

Ad and tracker blocking is v2 (ADR-010).

## Consequences

### Benefits

- One path for every web widget, with no plugin code in the view and no new IPC surface: the
  renderer and the shell meet only in core state.
- Every renderer overlay works unchanged; the core tests placement, resume, hold and the audio
  rule without Electron.
- A web-widget-only plugin costs no process and no code to review.
- Music and films in a web app carry on in the background and are controllable from Now playing.

### Costs

- While an overlay overlaps a web widget, the page is not visible at all rather than dimmed.
- A resumed web widget reloads its page; anything not in its URL is lost. Sign-ins survive.
- A background view costs a renderer's memory while it plays.
- A muted page minimised while playing is not kept.
- A declarative plugin's scope can vary only through the ADR-010 overrides.

## Alternatives Considered

### A separate transparent overlay view (spike S2)

Moves every renderer overlay into a second page above the web views. Right for drawing over a
playing video, but a large change; kept as the option if that is ever needed.

### The renderer talking to the shell directly

Bypasses the core, which could then not apply hold, resume or the audio rule, and widens the UI
view's preload.

### A process per web-widget-only plugin

Memory per instance for code whose only job is to answer `hello`.
