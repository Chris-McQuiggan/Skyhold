# ADR-024: Configurable Ambient Layout and Reach Zones

## Status

Accepted

Date: 2026-11-23

## Context

The ambient view (design 8.1) is a saved layout adjustable in edit mode
([ADR-015](ADR-015-band-layout-and-reach-zones.md)). Households need to choose which elements and
bands it shows, move reach zone boundaries without pretending the panel hangs elsewhere, let
content that does not fit scroll instead of being cut off, and optionally read event titles in the
month calendar. Placement is the household's choice: the design recommends, it does not restrict.

## Decision

### Layout elements

- A widget type may declare that it can be a **layout element**: `recommendedZones` (advice only:
  edit mode lights up recommended zones, dims the others, and marks an element placed elsewhere
  with a warning sign whose reason shows on tap), `minHeightPx` and `minWidthPx`, `scroll` (support
  and default), `multiple` (may appear more than once) and `requires` (capabilities; hidden
  without a provider). T1 types declare this in the widget catalog; a future T2 widget would
  declare it in its manifest. T3 web widgets cannot be elements: each would hold a live web view.
- Every element can be moved and removed, including timers.
- **Controls stay reachable wherever an element is placed:** the dock shows timers and their
  controls when no timers element is in the shared zone, and now-playing controls when no
  now-playing element is outside the stretch zone. Any other element in the stretch zone is a tap
  target that opens its full widget in a reachable zone.
- An element whose widget type is no longer known keeps its slot, is hidden, and shows as
  unavailable in edit mode so it can be removed.

### Editing

Edit mode keeps ADR-015's lock, PIN gate and grips. While editing, widgets show as placeholders
(their state stays mounted). The dock's top row becomes a **picker** of the elements that can be
added, with **Undo**, **Reset to default** and **Done**; running timers stay in its bottom row.

- **Zones are drawn:** a strip down each zone shows who reaches it and its name.
- **Dragging inserts:** the middle of a row means between its elements and opens a gap; a row's
  top or bottom edge means a new row; where two zones meet, the side of the line decides the zone.
  Dropping an element on the dock removes it. **Tapping does the same:** tap an element or picker
  entry, then a marked place. A tapped element shows **Settings** and **Remove**.
- **Rows follow their elements:** a row is created by dropping between rows and goes with its last
  element. A band holds at most three slots.
- **Resizing:** a grip on every boundary. Within a zone it shares the zone between two bands;
  between zones it moves where **this layout's** bands meet (`splits`), never the reach zones.
  Resizing stops at each element's minimum, or its scroll-control height when it scrolls.
- **Commands** (UI-only, edit mode only, undoable; [contracts](../../packages/core/README.md#layout-editing)):
  `layout.insert` (add or move as one step; a moved slot keeps its element's `instanceId`),
  `layout.remove`, `layout.remove-band`, `layout.split`, `layout.configure`, `layout.reset`,
  `layout.undo`, and `layout.fit-zones` from Settings. `widget.move` swaps app widgets in a working
  layout. `layout.insert` takes a zone (`newBand`) as well as a band, so a future channel such as
  voice can place an element without knowing band ids.

### Scrolling

- Each element instance has **Scroll when it does not fit**, defaulting from its declaration.
  Off, resizing stops at the minimum. On, height may go down to the scroll controls (about 160 px);
  scrolling is vertical only.
- Dragging scrolls; the edge with more content fades and shows a small **up** or **down** control,
  so scrolling is never a hidden gesture. No scrollbar. Everything that scrolls vertically uses
  this (`SkyScrollArea`).
- The frame scrolls, not the element. A scrolled element returns to its top on each return to the
  ambient view.

### Reach zone heights

- Reach zones are global: they describe the physical panel.
- **Settings › Display › Reach zones:** **From mounting height** (default) or **Custom**, dragging
  the two boundaries on a panel preview labelled with centimetres above the floor. Stored in
  canvas px, included in backups.
- The shared zone must hold the dock plus 320 px (the only hard limit). A stretch zone below
  200 px or an adult zone below 600 px is allowed with a note. Zones computed from the mounting
  never go below these minimums ([ADR-015](ADR-015-band-layout-and-reach-zones.md)).
- A boundary that would push a saved layout's band below its minimum names the band and offers to
  turn on scrolling; only a boundary that still cannot fit is refused. Only misfits the change
  causes count, so a layout that already does not fit (such as the shipped one on a landscape
  display) never blocks recording the mounting or choosing zones.
- Custom boundaries are stored with the canvas height they were set on, and scale with it when
  the display's shape changes (design 7.1).
- When the mounting height changes while custom zones are set, setup offers to keep or recompute
  them.

### Administrator's default layout

The core keeps an administrator's default for each shipped layout in the `widgets` document
(`defaults`, carried by backups). `layout.reset` restores it, else the shipped template. It is set
only on the admin remote's **Layout** page (**Use the current layout**, **Reset to the packaged
layout**; admin operations, [ADR-031](ADR-031-admin-remote.md)), and records the zone boundaries in
effect as `splits` with band and slot weights, so a reset restores every size as it was.

### Month calendar event text

The calendar element's month view has **Show event titles** (off by default) and **Smallest title
size** (12 px, 10–24). Off: markers and a count. On: one truncated line per event, with one text
size for the whole grid (the largest at which the busiest day fits, not below the minimum), then
"+n more". An explicit opt-in exception to ambient readability.

## Consequences

### Benefits

- Each household shapes its home screen without code changes, and the administrator's version
  survives a reset.
- Timer and media controls stay within reach through the dock, whatever the arrangement.
- Content that does not fit can scroll instead of being cut off.

### Costs

- More edit-mode UI, and saved layouts can differ structurally from the shipped templates, so
  migrations must handle unknown, missing and moved elements.
- A household can make a poor arrangement; recommendations, centimetre labels and reset limit it.
- After the reach zones change, a reset restores the default's own boundaries.
- Small month titles are not readable from across the room, by design.

## Alternatives Considered

### Zone restrictions per element

Safer by default, but overrides the household's judgement about its own panel and family.

### Several fixed ambient templates

Still ties households to a few arrangements and gives future plugin elements no place.

### Zone heights per layout, or cross-zone handles that move the reach zones

Zones describe who can reach which part of the physical panel; arranging one layout must not
change every other. A layout moves only where its own bands meet.

### Element-provided scrolling

Scroll controls would differ per element, and an element could omit them.

### Swapping on drop, or a dialog of places

Swapping cannot put an element between two others; a dialog covers the places it names.

### Per-cell text size in the month grid

Busy days would be tiny next to quiet ones.
