# ADR-035: A Declared, Versioned Plugin Manifest

## Status

Accepted

Date: 2026-12-02

## Context

Only bundled first-party plugins load (design 5.1). A plugin describes itself in two places: a
small `skyhold` block in its `package.json` (purpose, help, credential names, connections,
default settings, declarative web widgets), and its `hello` reply, which claims capabilities,
kinds, queries and commands at runtime. Gaps that matter once others write plugins:

- **Unchecked runtime claims.** `hello.provides` and `kinds` are accepted as sent. A plugin could
  claim `presence` or `display.control`, which drive display power.
- **Grants without requests.** The administrator types core command IDs into an instance's
  `grants` with no list of what the plugin asks for.
- **No settings schema.** Plugins validate their own settings; the admin remote edits them as raw
  JSON, and a plugin with complex settings needs a hand-built page (UK Transit).
- **No compatibility range.** The host sends `apiVersion`; a plugin cannot declare which versions
  it supports, so a mismatch shows only after start.
- **No network declaration.** ADR-012 planned a declared host list, shown to the administrator and
  checked by an SDK `fetch` helper; neither exists. Per-plugin memory limits from ADR-012 are not
  built either.
- **Types in the wrong package.** The manifest type lives in `apps/shell`, not the SDK plugin
  authors use.

## Decision

1. **One static manifest in the SDK.** The `skyhold` block of `package.json` is the manifest,
   typed and validated by `packages/sdk` with a published JSON Schema. Fields: `apiVersion` (the
   major version it needs and the lowest minor), `kinds`, `provides`, `queries`, `commands`
   (routed to it), `commandDecls`, `commandRequests`, `media`, `progress`, `settings` (a JSON
   Schema subset the admin remote can render), `credentials`, `connections`, `network`, `memory`,
   `purpose`, `help`, `experimental`, `locales`, and for declarative plugins `webWidgets`.
   Unknown fields are refused. The hub starts no instance of a plugin whose manifest is missing
   or invalid, or whose `apiVersion` it cannot serve, and checks `apiVersion` before the rest so
   a newer plugin is refused for its version, not for a field this hub does not know. The
   plugin's version is the `package.json` `version`; a `hello` reporting another is refused.
   `locales` lists the languages (BCP 47 tags) the plugin's own text (`purpose`, `help`,
   settings labels, command names) comes in besides the en-GB written in the manifest. Each is a
   vue-i18n JSON message file beside the manifest, `locales/<tag>/plugin.json`, laid out as the
   apps' own (`apps/*/locales/<tag>/`); a test checks the list against the files. The hub and
   admin remote show the viewer's language, else en-GB.
2. **`hello` is bounded by the manifest.** `hello` keeps only what depends on the instance
   (`webWidgets` built from settings, `castDeviceId`, configured widget templates, `webPages`).
   Anything else it claims must be a subset of the manifest, with each `commandDecls` entry equal
   to the manifest's; otherwise the host refuses the instance, which is down until retried.
   `provides` must be known capability IDs.
3. **Grants from requests.** The admin remote offers the manifest's `commandRequests` as choices;
   a grant outside them is refused on saving and ignored at start. Requests are core commands
   and the host permission `media:unbounded` (ADR-019).
4. **Forms from schemas.** The admin remote builds the settings form from `settings`, with
   `lookup` for choices, for every plugin, lists of objects included (Home Assistant's doorbells
   and cameras). **Edit as JSON** stays folded beneath each form. Hand-built forms are exceptions
   (UK Transit).
5. **Network declaration and helpers.** `network` lists fixed host patterns, hosts named by a
   setting (`{ "setting": "url" }`, the host of that instance's URL), and `lan` (private,
   link-local and IPv6 ULA addresses, and multicast SSDP) for plugins that discover devices. The
   SDK offers checked `fetch`, WebSocket and HTTP request helpers that refuse other hosts and log
   the attempt; every bundled plugin uses them, and a test fails on the raw APIs. The admin
   remote shows each instance's resolved hosts. This is transparency, not a sandbox, until the
   runtime can enforce it (design 15).
6. **Memory supervision.** `memory` declares, like a Kubernetes container's resources, a
   `limitMb` and optionally a `warnMb` below it. Without `warnMb` the warning is at a share of the
   limit, 80% unless config.jsonc sets another hub-wide. An administrator may override either
   figure for an instance in `config.jsonc`. The host samples `app.getAppMetrics()` per instance:
   above the warning it logs and shows it under **Settings › Status**; above the limit it
   restarts the instance through the usual backoff and circuit breaker (ADR-012).

Order of work: 4, then 5, then 6.

Third-party plugins stay unsupported until 1–3 and 5 are built and network enforcement exists.

Built: 1 to 6
([`manifest.ts`](../../packages/sdk/src/manifest.ts),
[`manifest.schema.json`](../../packages/sdk/src/manifest.schema.json), the admin remote's
[`SettingsForm.vue`](../../apps/admin/src/pages/SettingsForm.vue)). The JSON Schema validator
moved from the core to the SDK for this, and ignores annotations: `default`, `deprecated` and
`x-` keywords (`x-lookup`, `x-advanced`). A setting that may be an id or an object with details
declares both with `anyOf`, and the form offers the choice. Each bundled plugin's tests compare
its manifest with what its code claims in `hello`, and its settings schema with what its parser
accepts. For the network ([`net.ts`](../../packages/sdk/src/net.ts)), the host resolves each
instance's declaration against its settings and sends it with every request (SDK minor 6); the
checked helpers are `checkedFetch`, `checkedWebSocket` and `checkedRequest`
(`@skyhold/sdk/node-http`), and Home Assistant checks its host in its client library's
`createSocket` hook. A test fails when a bundled plugin uses `fetch`, `WebSocket` or Node's
network modules directly, except DLNA's incoming HTTP server, its address checks and SSDP (which
needs `lan`). DLNA declares `*`: it plays whatever URL a casting device gives it. The Config page
shows the hosts each instance may contact. For memory
([`plugin-memory.ts`](../../apps/shell/src/plugin-memory.ts)), the shell samples each instance's
working set every 15 seconds, clears a warning below 90% of it, restarts only after two samples
over the limit, and logs each instance's peak every hour, from which the bundled plugins' starting
limits (512 to 1,024 MB, with headroom) are to be tuned; `config.jsonc` takes `memory` per
instance and `pluginMemoryWarnPercent`, and the Config page edits both.

## Consequences

### Benefits

- The host and administrator can review what a plugin does before it runs.
- Plugin authors get one typed contract with a schema.
- New plugins need no admin remote code for settings or grants.

### Costs

- Every bundled plugin's manifest and tests change; `hello` handling gets stricter.
- A JSON Schema subset renderer in `apps/admin`.

## Alternatives Considered

### Keep runtime declarations

Simplest, and adequate for first-party plugins, but nothing can be reviewed before code runs.

### A separate manifest file

A `skyhold.json` beside `package.json` would avoid mixing concerns, but adds a file every tool
must find; `package.json` already carries the version and entry.
