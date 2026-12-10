# ADR-007: Use Temporal and Intl for Date and Time

## Status

Accepted

## Context

Skyhold displays calendar events, timer deadlines, local times and relative times across
locales and configured time zones. These values need consistent parsing and formatting without
adding a third-party date library to the runtime.

## Decision

Use Temporal for date/time operations and the platform's `Intl` APIs for locale-aware formatting.
Do not add a date library such as Luxon, and do not ship a Temporal polyfill, for the initial
application.

Native Temporal support comes from the Electron runtime. The canonical design and the
[environment specification](../environment.md) require a stable Electron release whose bundled
Chromium is version 144 or newer, and Chromium 144 includes Temporal.

## Consequences

- Date/time operations use explicit time zones and preserve the configured IANA time zone.
- Formatting follows the locale selected by the application.
- No polyfill is shipped. Lowering the Chromium minimum below 144 requires revisiting this
  decision.
- Code that runs outside the renderer (the main process, utility processes and plugin hosts) runs
  on Electron's bundled runtime. Confirm during runtime selection that Temporal is available
  there, and record the result.

## Verification

With Electron 45.2.3 (Chromium 156, Node.js 24.22.2), `typeof Temporal` is
`"object"` in the main process as well as the renderer, so the core can use Temporal in every
Electron process without a polyfill. Development Node.js 26 also provides it for headless tests.
