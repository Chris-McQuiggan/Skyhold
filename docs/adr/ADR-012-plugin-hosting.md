# ADR-012: Plugin Hosting and Supervision

## Status

Accepted

Date: 2026-11-22

## Context

ADR-002 requires every plugin instance to be isolated from the core and from other instances,
communicating only across the versioned SDK boundary. `datasource` and `cast-target` plugins run
code with network access; `webwidget` plugins are declarations plus a web view; a future `widget`
(T2) kind renders UI in the renderer. Electron's `utilityProcess.fork` starts a Node.js child under
Chromium's service infrastructure, with `serviceName`, `env`, `stdio` and `MessagePortMain`. The
Node.js permission model (`--permission`, `--allow-fs-read`, `--allow-fs-write`) is stable in the
Node.js Electron bundles; network restriction is not available there.

## Decision

### Hosting per kind

| Kind                        | Host                                                     | Transport                                                          |
| --------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------ |
| `datasource`, `cast-target` | One `utilityProcess` per instance                        | JSON-RPC 2.0 over a `MessagePortMain`, plus a media port (ADR-019) |
| `webwidget` (T3)            | No code host; a web view per instance (ADR-010, ADR-033) | None                                                               |
| `widget` (T2, future)       | Sandboxed iframe (`allow-scripts`, no same-origin)       | JSON-RPC over `postMessage`, relayed by the renderer               |

- The core sees only an `SdkConnection` and never Electron types; tests host plugins in-process
  through the same interface ([`in-process.ts`](../../packages/core/src/plugins/in-process.ts)).
- Each instance gets its own data directory, `serviceName: "plugin:<instanceId>"`, and an `env`
  stripped to an allowlist ([`plugin-launcher.ts`](../../apps/shell/src/plugin-launcher.ts)).
  Credentials travel only in `hello`, never in `env`, `argv` or files.

### Restrictions

- **File system (reduced guarantee).** The permission model is enabled through `NODE_OPTIONS`
  (`--permission --allow-fs-read=<plugin dir>,<data dir> --allow-fs-write=<data dir>`), because
  `utilityProcess` ignores it in `execArgv`. Writes outside the data directory, child processes
  and workers are denied, but **reads are not confined**: a plugin can read any file the Family
  Hub user can. Only first-party plugins load. The `EnableNodeOptionsEnvironmentVariable` fuse must
  stay on for this to work.
- **Network:** not restricted. Third-party plugins stay unsupported until network enforcement
  exists, through Electron's Node.js or a mediated proxy
  ([ADR-035](ADR-035-plugin-manifest.md)).

The [utility-permission probe](../../apps/shell/probes/utility-permission/README.md) re-checks both
on a new Electron version:

| How the flags are given | Permission model | Read outside | Write outside | Child process | Worker  |
| ----------------------- | ---------------- | ------------ | ------------- | ------------- | ------- |
| `execArgv` of `fork()`  | Off (ignored)    | Allowed      | Allowed       | Allowed       | Allowed |
| `NODE_OPTIONS` in `env` | On               | **Allowed**  | Denied        | Denied        | Denied  |

### Supervision

- Heartbeat every 5 s; unresponsive after 3 missed beats; `hello` must answer within 10 s.
- On exit, error or unresponsiveness the instance is `degraded` and restarts with backoff from
  1 s to 60 s; 5 failures in 10 minutes open the circuit breaker (`down` until `plugin.restart`).
- Shutdown: a `shutdown` request, a 2 s grace, then `kill()`.
- Memory limits per instance (sampling `app.getAppMetrics()` by `serviceName`) are not built;
  [ADR-035](ADR-035-plugin-manifest.md) includes them.

### Stronger isolation later

Because the host talks to an instance only through `SdkConnection` messages, moving plugins into a
stronger sandbox (a separate OS user, bubblewrap, or a systemd service with `ProtectHome=` and
`InaccessiblePaths=` per instance) needs a new launcher and a socket transport, not changes to the
SDK, plugins or core. Plugins must stay message-based and never rely on Electron-only APIs.

## Consequences

### Benefits

- Crash, hang and memory isolation per instance (ADR-002).
- The core stays Electron-free and testable.

### Costs

- One Node.js process per running datasource instance; per-process cost on the Pi 5 is not yet
  measured.
- Plugins can read the Skyhold user's files, including the credential store file (ADR-014).
- Network access is unrestricted.

## Alternatives Considered

### `worker_threads` in one host process

A native crash or out-of-memory takes down every plugin.

### `child_process.fork` with Electron as Node.js, or a system Node.js

The first makes plugins depend on `ELECTRON_RUN_AS_NODE` (the helper, ADR-032, already uses it as
root); production installs no separate Node.js.

### A separate OS user or systemd sandbox per plugin now

Confines reads, but needs an appliance helper and per-instance service management, and does not
work on development desktops. The path above keeps it open.
