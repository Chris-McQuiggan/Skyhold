# ADR-020: Capability Queries

## Status

Accepted

Date: 2026-11-22

## Context

Capability data reaches consumers only by push: a provider sends `state.update`, the core
validates and stores it, and consumers subscribe to the state path (design 5.4, ADR-016). That
suits small, current data such as weather or presence. It does not suit data a consumer asks for
on demand:

- browsing a photo library of tens of thousands of items, page by page;
- searching (by date, place, person or text);
- fetching one item's full detail when it is opened;
- building a slideshow deck from a chosen source.

Pushing all of that as state would exceed any sensible message size and keep the core holding
data nobody is looking at. Photos, recipes and media libraries all need them.

Constraints: the core owns provider selection and health (design 5.3); every boundary validates
its input; consumers never talk to a provider directly; the core stays Electron-free.

## Decision

### SDK method

`capability.query` is a host-to-plugin JSON-RPC request:

```ts
interface CapabilityQueryParams {
	capability: string; // e.g. "photos"
	query: string; // e.g. "photos.list"
	params: unknown;
}
// result: the query's result type; errors use JSON-RPC error objects
```

- Each capability that supports queries defines its query names, parameter and result types, and
  limits in `packages/sdk`, alongside its state type, with `check…Query` and `check…Result`
  validators, for example `photos` ([`packages/sdk/src/photos.ts`](../../packages/sdk/src/photos.ts)).
- A plugin declares the queries it answers in `hello` (`queries`).

### Core

- The core receives a query from a consumer, picks the selected provider instance for the
  capability, validates the parameters, sends `capability.query`, validates the result, rewrites
  media refs to media URLs ([ADR-019](ADR-019-plugin-media-path.md)) and returns it.
- Ids and cursors that reach consumers, in published state and in query results, are always
  prefixed with the provider instance (`<instanceId>/<id>`), so several providers of one
  capability cannot collide and consumers never need to know how many there are. Ids in query
  parameters must carry a prefix; the core strips it before the plugin sees them and routes the
  query to that instance. Ids from two instances in one query are refused. A query without ids
  goes to the selected provider. Merging results from several providers is left to each
  capability's consumer.
- Limits: a result is at most 4 MiB of JSON; 10 s timeout (`504`-like error to the consumer);
  4 queries in flight per instance, further ones queued; a query whose consumer has gone away is
  dropped from the queue. Timeouts and invalid results are logged for the instance but do not by
  themselves change its health.
- Queries are read-only by definition. Anything that changes provider data is a command
  (ADR-004, ADR-011).

### Bridge

The bridge protocol (ADR-016) carries queries:

```ts
// client -> core
{ kind: "query"; id: number; capability: string; query: string; params?: unknown }
// core -> client
{ kind: "queryResult"; id: number; ok: true; result: unknown }
{ kind: "queryResult"; id: number; ok: false; error: { code: string; message: string } }
```

Queries are available to the `ui` channel. They are not exposed to MQTT: MQTT commands that need
provider data (for example `photos.show` with a person's name) resolve it inside the core.

### Implementation

- SDK: `CAPABILITY_QUERIES` and limits in [`queries.ts`](../../packages/sdk/src/queries.ts); a
  plugin passes handlers by name, and `hello` reports them.
- Core: `QueryService` in [`plugins/queries.ts`](../../packages/core/src/plugins/queries.ts). Each
  capability's `mapIds` names where its ids are. The core splits a prefixed id at the first `/`
  (instance ids cannot contain one; provider ids may). An unprefixed id, or one naming an instance
  that is not running or does not answer the query, fails with `invalid-params` or `unavailable`.
  Queries in flight fail with `unavailable` when the plugin exits.
- Configured widgets add a widget id to queries, which then follow that widget's source mapping
  ([ADR-029](ADR-029-configured-widgets-and-source-mapping.md)).
- A closed bridge session cancels its queued queries; one already sent keeps its slot until it
  answers or times out.

## Consequences

### Benefits

- Consumers page and search large provider data without the core storing it.
- One validated path for every provider's on-demand data, with the same provider selection and
  health handling as pushed state.
- Results reach consumers already free of provider URLs and credentials.

### Costs

- A second data path beside `state.update`; each capability defines and tests its queries.
- Query results are not cached by the core; consumers cache what they show, and providers may
  cache upstream calls.

## Alternatives Considered

### Pushing everything as state

Unbounded size for libraries, and the core would hold data nobody is viewing.

### Plugin-registered commands (ADR-011) for reads

Commands are actions with exposure and confirmation policy; using them for reads would blur that
model, and their results are not validated against a capability schema.

### Letting the renderer call provider APIs

Needs credentials in the renderer and breaks capability-based provider swapping (design 5.3).
