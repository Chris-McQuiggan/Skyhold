# ADR-015: Band Layout and Reach Zones

## Status

Accepted

Date: 2026-11-22

## Context

The display is a physical object, not a desktop. The reference panel's active area in portrait is
about 68 cm wide and 121 cm tall (1080x1920 CSS px, about 15.9 px per cm): roughly one adult's
shoulder width, so people sharing it stand at different heights, an adult above a child, rather
than side by side. An on-screen keyboard is about 350 px tall. The panel hangs at one height:
mounted so the shortest regular adult (about 160 cm) can just reach the top, the top edge is about
200 cm above the floor and the bottom about 79 cm, so the top is beyond comfortable adult reach and
a young child reaches only the bottom 30–40 cm. An average adult's eyes are about 162 cm above the
floor, so up to about 180 cm is within easy reach. Always-available move and resize handles get moved
by leaning arms, children and cleaning cloths; optical touch registers a cloth like a finger.

## Decision

- A layout is a vertical stack of **full-width bands**. A band holds one widget or splits into a
  few side-by-side slots. Widgets snap to bands and slots and never overlap. Each widget's
  keyboard docks to the bottom of its band.
- **Reach zones** are computed from the recorded mounting height (defaults for a 200 cm top edge):
  - **stretch** (about 180–200 cm, 0–320 px): read-only glance content; no control exists only
    there;
  - **adult** (about 115–180 cm, 320–1350 px): adult widgets, protected confirmations, settings;
  - **shared** (about 79–115 cm, 1350–1920 px): the dock and every dismiss, stop and close control
    for notifications, alarms and timers.

  A computed zone is never smaller than its minimum, whatever the mounting: shared the dock plus
  320 px (an app there with a field above a three-row keyboard), stretch 200 px (the glance
  elements), adult 600 px (a widget with its keyboard). A zone
  grows to its minimum only into what its neighbours have beyond theirs; where the canvas cannot
  hold all three, the adult zone gives way first, then the stretch zone.

- **The person opening a widget chooses where it goes:** drag its icon onto a band or slot, or tap
  it and then a labelled target. MQTT opens in the adult zone unless the request names a zone or
  band. Opening into an occupied place replaces, never covers; MQTT never replaces a widget that
  holds the view.
- **Apps over the ambient view** get a band of their own (`app-adult`, `app-shared`) in their reach
  zone; the layout's bands stay untouched underneath. A shared app takes the shared zone above the
  dock; an adult app takes exactly the adult zone. Elements in a zone an app takes are hidden; the
  rest compress in proportion (keeping minimums while others have room, scrolling where they can,
  then drawn smaller). An app extends into a neighbouring zone only when nothing shows there, and
  only read-only above its own zone. The working layout is a saved layout applied by name, not by
  opening an app.
- **Expand** spans every zone down to the dock, over elements but never over another app, with a
  64 px status strip (time and date) kept at the top. A web widget's own fullscreen stays within
  its bounds.
- The layout is **locked**; moving and resizing need **Edit layout** (UI-only `layout.edit`, behind
  the settings PIN when set). Edit mode shows the whole layout; open apps stay mounted out of sight.
- v1 supports two simultaneous users, one in the adult zone and one in the shared zone.
- Displays of other sizes and shapes, including landscape, use the same bands and zones on a
  canvas of their own shape (design 7.1); zones come from their recorded mounting.

[ADR-024](ADR-024-configurable-ambient-layout.md) adds custom zone boundaries and editing of bands
and elements.

## Consequences

### Benefits

- Everyone can reach the controls they need; children can always dismiss alarms and go Home.
- Simultaneous users and their keyboards fit without covering each other.
- No accidental layout changes; no free positioning, overlap or z-order to manage.
- App height depends only on the reach zones, so households can shape the ambient view freely.

### Costs

- Less freedom to arrange widgets arbitrarily; three simultaneous users is not a v1 promise.
- Mounting height is a setup step, and layouts must adapt when it changes.
- Elements drawn smaller than their minimum can have controls below the touch target size.

## Alternatives Considered

### Floating windows with a snap grid, locked or not

Did not fit keyboards for several people in a portrait panel, ignored reach, and overlapping
windows hide each other.

### Expand over another app, or hiding elements that do not fit

The first hides another person's app; the second loses content that would be readable slightly
smaller.
