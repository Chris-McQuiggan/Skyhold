# ADR-010: Web Widgets Are Locked to Their Intent, Private by Default

## Status

Accepted

Date: 2026-11-22

## Context

T3 web widgets (design 4.2) load third-party pages (YouTube, self-hosted apps) into their own
`WebContentsView` and session partition. The kiosk has no browser chrome, address bar or external
browser. A widget that navigates away from its purpose is confusing at best, and at worst exposes a
shared family screen to arbitrary content. Defaults must favour privacy and security.

## Decision

The shell enforces this in [`web-views.ts`](../../apps/shell/src/web-views.ts).

### Baseline

- Electron's secure defaults: `contextIsolation`, `sandbox`, no `nodeIntegration`, `webSecurity`.
  Web views get no preload unless a declaration asks for the resolution cap (below). Keyboard text
  and the media bridge (ADR-022) run as fixed shell code in an isolated world, never plugin code.
- A content security policy for the Vue renderer.
- Every device permission is denied (camera, microphone, geolocation, notifications, MIDI, HID,
  serial, USB, Bluetooth, clipboard read, display capture, persistent storage). Fullscreen is
  allowed and scoped to the widget (design 4.2).
- Downloads and new windows (pop-ups) are refused; a refused pop-up is reported like a blocked
  navigation.

### Navigation scope

Each web widget declaration has a scope, declared by the plugin and enforced by the host on
`will-navigate`, `will-frame-navigate` (main frame), `will-redirect` and `setWindowOpenHandler`:

| Scope    | Allowed main-frame destinations                                 | Example                                             |
| -------- | --------------------------------------------------------------- | --------------------------------------------------- |
| `locked` | A fixed list of origins, including any sign-in origins it needs | YouTube (`youtube.com` plus Google sign-in origins) |
| `domain` | One configured host, or a domain and its subdomains             | A self-hosted app at `mealie.example.org`           |

- A navigation outside the scope is cancelled, and the frame shows a small dismissible message
  naming the blocked host. Nothing opens elsewhere.
- A plugin cannot widen its scope at runtime. A declarative instance may add `https:` origins to
  a `locked` scope with `extraOrigins` in its host configuration (ADR-033).
- Non-web schemes (`file:`, top-level `javascript:`, `chrome:`, custom protocols) are always
  blocked.

### Resolution cap

A declaration may set `maxVideoHeight` (ADR-033). Only then the view gets the fixed shell preload
`web-preload.cjs`, sandboxed with context isolation, which uses
`contextBridge.executeInMainWorld` to make `MediaSource.isTypeSupported` (and
`ManagedMediaSource`'s) and `navigator.mediaCapabilities.decodingInfo` refuse video whose short
edge exceeds the cap, before the page's scripts run. It exposes and sends nothing. It is a hint,
not a guarantee: a player that omits sizes, or asks from a worker, is not capped. Removing
`maxVideoHeight` turns it off.

### Privacy

- Each instance has its own `persist:<instanceId>` partition, so cookies are never shared between
  widgets or accounts. **Sign out and clear site data** is on the admin remote (ADR-031).
- No referrer, crash or telemetry data leaves the device except through the page's own requests.

### Future

- **Per-widget overrides** for chosen permissions, downloads and sign-in pop-ups (opened as a
  modal inside the same frame and session), set in the instance's host configuration, never from
  inside the page.
- An `open` scope: any `https:` origin (and `http:` only on private addresses), for a general
  browser widget the administrator adds explicitly. Plugins never declare it.
- **Ad and tracker blocking (v2):** the
  [Ghostery engine](https://www.npmjs.com/package/@ghostery/adblocker) (MPL-2.0, approved in the
  dependency register), wired into each session's single `webRequest` listener by Skyhold's
  own code together with the navigation policy (the `-electron` wrapper replaces existing
  listeners and fails on a second session). On by default with a per-widget switch; filter lists
  shipped as data and compiled at build time; online updates opt-in; cosmetic filtering through
  a purpose-limited preload. It does not reliably remove YouTube in-stream ads.

## Consequences

### Benefits

- Each widget does one job, which suits a shared family screen and children's use.
- One request pipeline per session keeps policy predictable and testable.

### Costs

- Locked widgets need maintained origin lists; a sign-in flow that adds an origin is blocked until
  the list is updated. The blocked-host message makes this diagnosable.
- A site that needs a pop-up, a download or a device permission cannot use it in v1.
- v1 web widgets show ads and allow trackers on the pages they load.

## Alternatives Considered

### Brave as the web engine

Electron bundles its own Chromium and Brave is not embeddable; its blocking engine needs native
bindings rebuilt per Electron ABI.

### No navigation scope

A kiosk with no address bar gives users no way to notice or recover from an unexpected
destination.
