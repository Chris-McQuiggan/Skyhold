# ADR-029: Configured Widgets and Source Mapping

## Status

Accepted

Date: 2026-11-25

## Context

Widgets consume capabilities, never a specific plugin (design 5.3), and several plugin instances
may provide one capability. One automatic choice per capability is not enough: an adult and a
children's library may both provide `video.library`, and the children's app must never show the
adult one; one widget may take a video library and a TV guide from different services; and a
household may prefer one music library over another. What a household sets up and pins must
outlast short-lived widget instances (design 4.2).

## Decision

Details and state paths are in [the core README](../../packages/core/README.md#configured-widgets).

### Configured widgets

- A **configured widget** (an "app") is a widget type with an id, name, icon, a **source mapping**
  for the capabilities it uses, and optionally chosen `items`. It is what the dock and **Apps**
  show, what `pinnedApps` names and what `widget.open` opens; published at `settings.widgets`.
- A type declares `requires` and `optional` capabilities.
- Every launchable type has a **default configured widget** whose id is the type id, mapped to the
  core default. It can be removed (stored as hidden) and added back, not deleted.
- A type marked `configurable` but not `launchable` (Commute) is a **glance-only** configured
  widget: never in the dock, the panel's Apps menu or `widget.open`; the core resolves sources for
  its elements ([ADR-034](ADR-034-commute-pages-and-departures.md)).
- **Set up only on the admin remote's Apps page** ([ADR-031](ADR-031-admin-remote.md)): add,
  rename, change icon, remap, hide, remove. `settings.update` on the panel rejects `widgets`, so a
  child or anyone with the PIN cannot widen what a children's app shows. Pinning stays on the
  panel under **Settings › Dock**.

### Source mapping

- Each capability maps to **default** (the core's choice), **prefer** (a list of instances; the
  first not down is used, degraded ones with last-known data), or **all** (every listed instance,
  or every instance, for merged capabilities: `lists`, `travel.time`, `transit.status`,
  `transit.departures`).
- **A mapped capability never falls back outside its mapping.** This is the children's boundary.
- The core resolves each open widget's sources at `widgets.sources.<widgetId>`; widgets read
  `plugins.byInstance.<instanceId>.<capability>`. Queries carry the widget id and are routed to its
  sources; ids from an instance outside the mapping are refused (`not-allowed`). Widget code
  cannot choose a source.
- When a `prefer` mapping's resolved instance changes, an open widget starts over on the new
  source. Default mappings never restart a widget.
- **Resume is per configured widget.**
- `widget.open` accepts `configured` (an id) as an alternative to `type` (which opens the type's
  default), with its existing exposure (`ui`, `mqtt`).
- `widgets.available` lists configured widgets whose type is set up and whose required
  capabilities each resolve to an existing instance.

### Restricted instances

`"restricted": true` on an instance in `config.jsonc` (never settable by the plugin) means: never a
core default, never in an unlisted **all**, ids refused by queries and by list, entity and player
commands unless a configured widget maps it. Its data reaches only widgets whose mapping names it.

### Templates from plugins

A plugin's `hello` may declare configured widget templates (type, name, icon, which capabilities
map to the new instance). The core adds them when an instance is created. Deleting an instance
from the configuration removes it from every mapping; an added app left with a required capability
mapped to nothing is removed and unpinned, and a type's default app goes back to the core default.

## Consequences

### Benefits

- Several libraries of one kind each get their own app; a children's app shows only its
  restricted account.
- A widget can combine capabilities from different services, and prefer one source over another.
- Merged capabilities are one case of a general rule.

### Costs

- `CapabilityStore` publishes every provider's data, not only the selected one.
- The dock, Apps, availability, resume and pinning work on configured widgets, not types.
- Without the admin remote, a household cannot add apps or change sources; defaults and templates
  still apply.
- MQTT discovery does not list configured widgets.

## Alternatives Considered

### Better automatic selection

Any automatic choice can show the adult library in the children's app after one wrong guess.

### One provider per configured widget

Could not take different capabilities from different services.

### One widget type per plugin instance

Catalog types would appear and disappear at runtime.

### A source picker inside the widget, or app setup on the panel

A child can press a picker; panel setup leaves the children's boundary one PIN away.
