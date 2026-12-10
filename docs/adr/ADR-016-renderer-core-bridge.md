# ADR-016: Renderer-Core Bridge and UI Loading

## Status

Accepted

Date: 2026-11-22

## Context

The design (3.3) says the renderer talks to the core over a typed IPC bridge (contextBridge plus
MessagePort) whose contract has the same shape as the MQTT contract. This ADR
settles the transport, the message set, how the page obtains its port and how the renderer is
loaded. Constraints found in Electron:

- Chromium does not load ES module scripts from `file://` pages, so a Vite build loaded with
  `loadFile` renders nothing.
- A port sent to the preload as soon as the page loads can arrive before the page's module
  script has registered its `message` listener, and is then lost.
- Hosts such as editor extension processes may set `ELECTRON_RUN_AS_NODE=1`. Electron then runs
  as plain Node.js and `import { app } from "electron"` fails.

## Decision

- **Contract.** Bridge protocol version 1, defined in
  [`packages/core/src/bridge/protocol.ts`](../../packages/core/src/bridge/protocol.ts). The
  client sends `subscribe`, `unsubscribe` and `invoke`. The core answers with `hello`, `state`
  (path and value), `result` (a `CommandResult`), `event` and `error`. Any transport that can
  carry JSON values implements `BridgePort`.
- **Channel.** The host that creates a session fixes its channel (`ui` for the shell's own
  renderer). A client cannot name or change its channel. The MQTT bridge has its own adapter
  (channel `mqtt`), and the admin remote uses a separate API (ADR-031).
- **Port handshake.** The sandboxed, context-isolated preload exposes only a marker
  (`window.skyhold`). When the page is ready it posts `skyhold:connect` to itself. The
  preload forwards that to the main process, which checks that the sender is the UI view's main
  frame, creates a `MessageChannelMain`, connects one end to the core and transfers the other to
  the page. Each page load gets a new session; the previous one is closed.
- **Loading.** The renderer build is served from the privileged custom scheme
  `skyhold://ui/`, registered as standard and secure, with paths confined to the build
  directory. Navigation away from the page, new windows and all permission requests are denied.
  `SKYHOLD_UI_URL` points the shell at the Vite dev server instead.
- **In-page development harness.** Without the shell (`pnpm dev:ui`, component tests), the
  renderer starts the headless core inside the page and connects to it through an in-memory
  port pair, using the same protocol. It is a development aid only; the UI code is the same in
  both cases and still holds no authoritative state.
- **Launcher.** `apps/shell/start.mjs` starts Electron with `ELECTRON_RUN_AS_NODE` removed.

## Consequences

### Benefits

- One contract serves the renderer, tests and later remote clients, matching the MQTT shape.
- The page has no Node.js or Electron API surface; the only IPC is one port request.
- The UI can be developed and component-tested in a plain browser against the real core.
- The custom scheme gives the renderer a stable, non-opaque origin for a CSP.

### Costs

- The in-page harness bundles the core into the renderer build as a lazily loaded chunk.
- The custom protocol handler is code the shell owns and must keep confined (it is unit tested).

## Alternatives Considered

### `loadFile` with a classic (non-module) bundle

Avoids the custom scheme, but keeps an opaque `file://` origin and fights Vite's output format.

### `ipcRenderer.invoke` per command through `contextBridge`

Simpler at first, but it needs a second mechanism for state pushes and events, and does not
share a shape with MQTT or the admin remote.
