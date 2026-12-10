# ADR-025: Glance element settings live on the element

## Status

Accepted

Date: 2026-11-23

## Context

Glance elements need their own settings (a calendar's view, which lists a Lists element shows,
Commute's pages), and an element may be placed more than once
([ADR-024](ADR-024-configurable-ambient-layout.md)), so global settings cannot hold them.

## Decision

- An element type may declare settings in `ElementDecl.options`: each a choice, a toggle, an
  integer range, or `ids` (distinct ids of things a capability provides, at most `max`, each at
  most 300 characters), with a default. For example the calendar declares `view`, `monthTitles`
  and `monthMinTitlePx`; Lists declares `allLists`, `lists`, `rotate` and `rotateSec`; Commute's
  are in [ADR-034](ADR-034-commute-pages-and-departures.md).
- For `ids`, the core checks only the shape, so a choice survives its provider being down; the
  dialog offers to remove ids no provider offers. An empty set means none; "everything, including
  what is added later" is always a separate toggle.
- A placed element's values are stored on its layout slot as `options`, beside `scroll`, and move,
  save and restore with the slot exactly as `scroll` does. A new element starts from the defaults.
- `layout.configure` (UI-only, edit mode only, so behind the settings PIN) takes `options` as well
  as `scroll`. The core checks every key and value against the type's declaration and merges it
  into the slot's values.
- `layout.resolved` gives each slot its `options` with defaults filled in. The renderer passes them
  to the widget; the core uses them where it decides visibility.
- In edit mode, an element with declared settings shows a **Settings** control that opens its
  dialog.
- The full calendar widget, opened from Apps or the element, starts on the agenda view.
- Photos keeps its slideshow settings in its own service, because they drive a core-side
  slideshow.

## Consequences

### Benefits

- One place for every glance element's settings: the element itself, in edit mode.
- Each placed element has its own settings, so two calendars can differ.
- New element settings need only a declaration and the UI for them; validation and storage are
  shared.

### Costs

- Changing a calendar's view needs edit mode, a few more taps than a global setting.

## Alternatives Considered

### Keep the values global and move only the controls into edit mode

Simpler, but a setting shown on one element would silently change every other one, and a second
calendar element could never differ.

### A separate service per element type

Needed only where settings drive a core service (Photos); layout choices belong on the slot.
