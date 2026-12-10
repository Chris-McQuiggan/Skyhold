# ADR-034: Commute Element Pages and the Departures Capability

## Status

Accepted

Date: 2026-11-29

## Context

The Commute element (design 8.1) needs to show travel times, line status and live departures,
with each page under the household's control. The data comes from plugins such as
[UK Transit](../plugins/uk-transit.md) and Home Assistant, but the element must not depend on any
one (design 5.3). Plugin instances say what they provide (lines, boards, destinations); something
must say which of those each page shows. Commute is only a layout element, and configured widgets
([ADR-029](ADR-029-configured-widgets-and-source-mapping.md)) existed only for openable types.

## Decision

### Pages

| Page            | Id           | Capability           | Items                             | Shows                                            |
| --------------- | ------------ | -------------------- | --------------------------------- | ------------------------------------------------ |
| Travel times    | `times`      | `travel.time`        | Destinations                      | Time per destination, slower than usual in words |
| Line status     | `status`     | `transit.status`     | Lines, routes and train companies | Each chosen line's status                        |
| Live departures | `departures` | `transit.departures` | Boards                            | Each chosen board's next trains                  |

### Element settings

Set in edit mode (`ElementDecl.options`, [ADR-025](ADR-025-element-settings.md)); the element is
`multiple`, so two can show different pages.

| Setting                                     | Default | Meaning                                                          |
| ------------------------------------------- | ------- | ---------------------------------------------------------------- |
| `carousel`                                  | on      | Off: shows only `page`, with no navigation                       |
| `page`                                      | `times` | The page shown with the carousel off, and first with it on       |
| `showTimes`, `showStatus`, `showDepartures` | on      | Whether the carousel has that page                               |
| `rotate`, `rotateSec`                       | on, 15  | Turns by itself (5–300 s), waiting 60 s after a touch            |
| `departureRows`                             | 3       | Most trains per board (1–10)                                     |
| `app`                                       | none    | Which Commute app it shows; none means Commute's own (`commute`) |

- Carousel off: exactly `page`, even with nothing to show. Carousel on: the enabled pages with
  something to show, in table order. No page enabled hides the element outside edit mode.
- Turning (swipe, dots, arrows) is allowed in any zone. With `rotate` off, it returns to `page`
  after 3 minutes untouched.
- A page keeps its place while its app names sources or items for it, even when they are down:
  it shows last-known data with its age, or says what is unavailable.
- Content scrolls within a page; the element never grows.

### Commute apps on the admin remote

- Commute is a **glance-only configured widget type**: the catalog flag `configurable` (true for
  every launchable type and Commute) decides what the **Apps** page lists; `launchable` still
  decides the dock, the panel's Apps and `widget.open`. A glance-only app is never pinned. More
  apps can be added, for example one per person.
- **Each page has its own sources:** every source (default) or chosen instances in order
  (ADR-029's `all` mapping; `prefer` is not offered, since sources have different items). The
  three capabilities are merged (`MERGED_CAPABILITIES`).
- **Then items:** everything (default, including later additions) or exactly the chosen ones, in
  order, stored as `items` beside `sources` (by capability; `{ instance, id }`; at most 100 each).
- **Choices are exact.** A chosen source or item that is down or gone stays chosen and is marked
  on the Apps page. The same line from two sources is two items. Restricted instances are never
  part of every source.
- **Elements resolve sources:** the core publishes an element's instances at
  `widgets.sources.<widgetId>` and its items at `widgets.items.<widgetId>`, and decides visibility
  (`WidgetService.isVisible`). Widget code cannot choose a source.
- No command or admin operation is added: `widgets.read` also returns each provider's items for
  these capabilities, and `widgets.update` accepts `items`.

### Departures on screen

- Each train shows its time, destination, platform when known, and state in words ("On time",
  "Exp 08:19", "Delayed", "Cancelled"), never by colour alone. Predicted-only trains show minutes,
  and "Due" below one minute; the UI counts down from instants.
- A board limited to one platform says so in its heading; otherwise each train shows its platform.
  A board says how many trains were left out for having no platform yet.
- Old data shows its age; with no trains left because data is old it says "No live departures".
- A line with `scope: "operator"` says "Whole company".
- Provider credits are listed in **Settings › System › Data credits**, not on the element.

### Capabilities

Schemas are in [`packages/sdk`](../../packages/sdk/src/capability-data.ts), checked by
`checkCapabilityData`.

- **`transit.departures`:** up to 20 boards, each with the provider's `id`, `name`, optional
  `platforms`, up to 20 departures soonest first (already filtered to its platforms),
  `withoutPlatform`, a provider-neutral `problem` and `updatedAt`; optional `attribution`. A
  departure has `destination`, optional `via`, `line`, `colour`, `platform`, `scheduledAt` and/or
  `expectedAt`, `state` (`on-time`, `expected`, `delayed`, `cancelled`, `scheduled`, `predicted`)
  and the provider's `reason`.
- **`transit.status`:** optional `attribution`, and `scope: "operator"` on a line whose status is
  for its whole operator.
- **`travel.time`:** destinations have an optional `id` (the name otherwise).
- **Platform filtering belongs to the provider**, configured per board in the plugin instance's
  settings, because platform naming differs by service.

## Consequences

### Benefits

- Delays and next trains are a glance away without another element taking space.
- Every choice is kept exactly, including while a provider is away.
- Any region's transit plugin can fill the same pages.

### Costs

- A page may be out of sight when someone looks; carousel off or two elements answer that.
- Three places to configure: the plugin instance (what exists), the app (what a page uses) and the
  element (how pages show). Without the admin remote, every Commute element shows everything.
- Every plugin item is fetched whether or not an app shows it.

## Alternatives Considered

### Separate elements for status and departures

Take space the ambient view lacks; two Commute elements with the carousel off give the same result.

### Showing status only during a disruption

Quieter, but the page would come and go unasked. Could be a later setting.

### A page per station

With several stations a given page comes round too rarely.

### Filtering platforms in the element

The element would need to know how each service names platforms.

### Choosing items on the element or holding stations in the app

Long lists do not suit the panel, two elements could not share a choice, and app-held stations
would need a new SDK request and a second configuration of what a plugin provides.
