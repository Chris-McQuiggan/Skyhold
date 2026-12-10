# ADR-011: Plugin-Registered Commands

## Status

Accepted

Date: 2026-11-22

## Context

The plugin manifest lets a plugin register commands (`commands?: string[]`, design 5.1). Examples
are "play this playlist" in Music Assistant or "open recipe" in Mealie. Every action except
direct drawing is a command, and a channel may invoke only commands whose `exposure` includes it
(design 4.1, ADR-004). The design does not say how plugin commands are named, who sets their
exposure, how they reach a particular plugin instance, or whether they appear in the v1 exposure
table.

Requirements: a plugin must not be able to grant itself reach (design 5, ADR-002). Exposure
changes for MQTT need the user's approval. Voice exposure is a v2 decision.

## Decision

- **Declaration.** A plugin declares each command in its `hello` and manifest as a `CommandDecl`
  in `commandDecls`: its full id, a JSON Schema for its arguments, and optionally
  `requiresLocalConfirmation: true`. (`commands` lists the core commands the core may route to
  the plugin, ADR-023.)
- **Namespace.** The registry ID is `plugin.<pluginId>.<name>`, for example
  `plugin.music-assistant.play-playlist`. A plugin cannot register an ID outside its namespace, and
  cannot shadow a core command.
- **Instance targeting.** The registry adds a required `instanceId` argument. Arguments are
  validated against the declared schema at the core edge before they cross the SDK boundary. The
  handler forwards the call to that plugin instance as a JSON-RPC request and applies a timeout.
- **Exposure.** Every plugin command is `ui`-only. Opening one to further channels is an
  administrator's choice, never the plugin's: in v1 none can be opened, and
  [ADR-037](ADR-037-admin-command-exposure.md) (proposed, v2) adds that choice per command.
- **Confirmation.** A plugin may make its commands stricter (require local confirmation) but never
  looser. Since plugin commands are UI-only, confirmation matters once a channel can be opened
  (ADR-037).
- **Plugin-to-plugin.** A plugin may request another plugin's command only through
  `commandRequests` and an explicit per-instance host grant, as for core commands.
- **Exposure table.** The v1 table in design 4.1 covers core commands. Plugin commands are
  governed by this ADR's rules, so the table does not list them one by one. The rule "commands not
  listed are UI-only" therefore holds for them.
- **Lifecycle.** Commands are registered when an instance starts. While the instance is `down`
  they stay listed, but they fail with an explicit `unavailable` result. A call naming an
  instance that no longer exists fails with `unknown-instance`.

## Consequences

### Benefits

- Plugins can offer actions without changing core code or the core exposure table.
- Every remotely reachable plugin command is the result of an explicit, visible user choice.
- Validation happens in the core, so a broken plugin never receives malformed arguments.

### Costs

- Automations cannot reach a plugin's commands until the administrator can open them (ADR-037).

## Alternatives Considered

### Plugins declare their own exposure

Rejected. It lets a plugin grant itself remote reach, which contradicts design 5 and ADR-002.

### List every plugin command in the v1 exposure table

Rejected. It couples the core design document to every plugin release. The per-instance opt-in
gives the same control.

### Unnamespaced command IDs

Rejected. Two plugins could collide, and a plugin could shadow a core command.
