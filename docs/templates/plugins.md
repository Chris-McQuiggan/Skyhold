# <Plugin Name> Plugin

The canonical requirements are in [the design](../skyhold.md); this document adds
provider-specific detail. Keep shared capability contracts provider-neutral; put only this
provider's behaviour here.

## Purpose

What the plugin does and why it exists.

## Status

Draft, awaiting approval | Approved | Built (v1, v2 or vx) | Experimental

## Manifest summary

| Field             | Value                                                                    |
| ----------------- | ------------------------------------------------------------------------ |
| Kinds             | `datasource` \| `widget` \| `webwidget` \| `cast-target` \| `voice` \| … |
| Provides          | Capability IDs from the [catalog](../architecture/capabilities.md)       |
| Consumes          | Capability IDs, if any                                                   |
| Command requests  | Core commands needing a host grant, with argument limits, or none        |
| Network           | Hosts contacted, as declared in the manifest's `network`                 |
| Runtime libraries | Third-party runtime dependencies (must satisfy design section 11)        |

## User experience

What becomes available to users (widgets, actions, suggestions).

## Configuration

Per plugin instance. Mark which settings are credentials; credentials are never logged.

The plugin's `package.json` has a `skyhold` block, its manifest
([ADR-035](../adr/ADR-035-plugin-manifest.md), schema in
[`manifest.schema.json`](../../packages/sdk/src/manifest.schema.json)). It declares the SDK
`apiVersion` the plugin needs, everything its `hello` claims (`provides`, `kinds`, `queries`,
`commands`, `commandDecls`, `media`, `progress`), and `commandRequests`, the grants it may be given
(the command requests above). `apps/shell/test/plugin-manifest.test.ts` checks that the manifest
matches what the code claims, and lists each plugin's requests.

Its `settings` is a JSON Schema of an instance's settings (an object with
`additionalProperties: false`), from which the admin remote builds the form: give each setting a
`title`, a `description` where it helps and its `default`; mark rarely changed ones
`x-advanced`, settings no longer used `deprecated`, and those found with the plugin's `lookup`
`x-lookup` with the kind. A text that nobody should type says what it is chosen with: `"x-widget": "icon"` for a
picker of icons, `"app"` for a list of the panel's apps, stored by their ids, and `"choice"` for a list of what the
`lookup` of its `x-lookup` offers, also stored by id. The test above also checks the schema against settings that use
every setting, as the plugin's own parser accepts them. Text in further languages goes in
`locales/<tag>/plugin.json` beside `package.json` (vue-i18n JSON: `purpose`, `help.text`,
`settings.<name>.title` and `.description`), with each tag listed in `locales`. The manifest itself is in
English, so `en-GB` is not listed. Any other text people may read or hear, such as health reasons and a voice
assistant's replies, is in `locales/en-GB/plugin.json` as well as in the other languages.

Its `network` lists the hosts it contacts: host patterns, `{ "setting": "url" }` for the host of
a URL setting, `lan` for devices on the home network and `*` for any host. The plugin reaches the
network only through the SDK's `checkedFetch`, `checkedWebSocket` and `checkedRequest`
(`@skyhold/sdk/node-http`), or `connectSecure` (`@skyhold/sdk/secure-socket`) for a WebSocket to a service with a
certificate of its own, which refuse other hosts; the same test fails on direct use. For a
JSON REST API, the SDK's `restClient` adds time limits and error kinds on top of `checkedFetch`.

Its `memory` gives `limitMb`, above which the hub restarts an instance, and optionally `warnMb`;
start generously and tune from the hourly peaks in the hub's log.

The admin remote also reads from the block: `credentials`, the
key names it reads with the usual one first (empty when it needs none), and `defaultSettings`, the
settings a new instance starts with, in `config.jsonc` form and without the URL. Each default must
equal what the plugin assumes when that setting is left out;
`apps/shell/test/plugin-manifest.test.ts` checks this for each bundled plugin.

The block also has `purpose`, what the plugin adds in a few words, and, for a plugin with a key,
`help`: `text` saying where the key and URL come from, and an optional https `url` to the
service's own documentation. Check the link and the steps against the service's current
documentation. The instance's **Connection and keys** on the Configuration page shows both.

If the service has several products, each with its own key and URL, the block also declares
`connections`. For each one it gives an `id`, a `name`, the `key`, the URL setting (`url`) with its
`origin`, whether it is `optional`, and optionally `purpose` (what it adds) and `help` (an https
link and text saying where its key and URL come from). The instance's **Connection and keys**
then shows each URL beside its key, and
the hub refuses a URL with another origin
([ADR-031](../adr/ADR-031-admin-remote.md)).
`probe` then returns a result for each connection it tests. The card tests one connection at a
time, by sending only that connection's key.

If the service gives a pairing code, one line with its address, its key and perhaps more, the block declares
`pairing`: the `prefix` that a code starts with, the `settings` it fills in and the `key` it holds, each a field
of that name in the code. A code is the prefix and then JSON in base64url. The card takes a pasted one apart.

A plugin whose settings need ids that only its service knows (stations, lines) may answer `lookup`
and have a settings form on the Configuration page
([ADR-031](../adr/ADR-031-admin-remote.md)).
List each lookup `kind` in the plugin document.

Required:

- Setting

Optional:

- Setting

## Integration

External system, API or protocol, and links to its current official documentation.

## Connection probe

What the plugin's `probe` request does for the admin remote's **Test connection**: the one
read-only request it makes with unsaved settings and credentials, and what each result means. Or
"Not supported", with the reason.

## Failure behaviour

| State      | Examples | Behaviour |
| ---------- | -------- | --------- |
| `degraded` |          |           |
| `down`     |          |           |

## Future work

- Enhancement

## Definition of done

- [ ] Requirement
