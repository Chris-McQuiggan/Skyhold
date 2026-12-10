# ADR-009: Local Persistence Uses SQLite Through better-sqlite3

## Status

Accepted

Date: 2026-11-22

## Context

The core owns all authoritative state (design 3.2). Some of it must survive a restart: settings,
saved layouts, widget instances, plugin instances and their non-secret settings, timers (design
4.5) and the guest Wi-Fi details. Backup and restore (design 7.4) exports the same data.
Credentials are stored separately (design 5.2) and are out of scope here.

The data is small (kilobytes to low megabytes) and changes infrequently (a timer transition, a
layout save, a settings change). It must not be corrupted by a power cut, which is likely on a
kitchen appliance. A mature, transactional storage engine is preferred over in-house
atomic-file code.

`packages/core` imports nothing from Electron (design 3.2), and runtime dependencies are limited
to the allowlist in design section 11.

`node:sqlite` is not stable in the Node.js Electron bundles and has no asynchronous API.
better-sqlite3 13 uses Node-API, so its prebuilt Linux x64 and arm64 binaries work across Node.js
and Electron versions without rebuilding. Its API is synchronous.

## Decision

Persist core state in **one SQLite database accessed through `better-sqlite3`**, behind a
storage interface. That interface lets the engine move to `node:sqlite` later without touching
callers.

- **Interface.** The core depends on a `DocumentStore` interface (`read`, `write`, `list`,
  `remove` by document key, and `transaction`). The SQLite implementation is
  [`store/sqlite.ts`](../../packages/core/src/store/sqlite.ts), exported as `@skyhold/core/store/sqlite`. The shell supplies the database path, so the core
  never imports Electron. Tests use an in-memory implementation, plus the SQLite implementation on
  `:memory:`.
- **Layout.** A `documents` table (`key` primary key, `schema_version`, `json`, `updated_at`)
  holds the core's documents (`settings`, `layouts`, `widgets`, `timers`, `plugins/<instanceId>`).
  A `plugin_kv` table (`instance_id`, `key`, `value`) holds plugin storage. Plugins reach it only
  through the SDK, within a size cap, and never open the database themselves (ADR-012). Keeping
  documents as validated JSON keeps the schemas with their owning packages, as the design
  requires.
- **Validation and migrations.** Every document is validated against its owning package's JSON
  Schema on read and write. Each document type has ordered, pure migration functions
  (`n -> n+1`), unit-tested with fixtures. Database-level schema changes use SQLite's
  `user_version` and run in a transaction at startup. A database or document from a newer version
  than the app is opened read-only and raises a health notice. It is never overwritten.
- **Durability.** Use `journal_mode=WAL` and `synchronous=FULL`, and write each logical change in
  a single transaction. Write timer transitions immediately. Coalesce high-frequency writes, such
  as layout drags, with a short debounce.
- **Recovery.** Run `PRAGMA quick_check` at startup. On failure, keep the damaged file as
  `<name>.corrupt-<timestamp>`, restore the most recent automatic snapshot (below), and raise a
  `notice` through the health model. Never silently discard user data.
- **Snapshots and backup.** Take a daily rotating snapshot (keep the last 7) with SQLite's online
  backup API. A user backup (design 7.4) exports a snapshot plus the encrypted credential store.
  Restore runs the same validation and migrations.
- **Main thread.** Queries are small and indexed, so synchronous calls are expected to take well
  under a millisecond. If the p99 on the Pi 5 exceeds 5 ms (not yet measured),
  move the store into a utility process behind the same interface.
- **Packaging.** Ship only the prebuilt binary for the target architecture (`linux-x64` or
  `linux-arm64`), and strip the package's sources and other platforms' prebuilds at packaging
  time. Make sure no stale locally compiled `build/Release` binary is packaged instead.

**Planned switch to `node:sqlite`.** On each Electron upgrade, re-check the
stability of `node:sqlite` in that line. If it is a release candidate or better and supports the
pragmas, transactions and backup used here, replace the SQLite module behind `DocumentStore`, and
remove better-sqlite3 from the allowlist and licence report. The database file format is SQLite in
both cases, so no data migration is needed.

## Consequences

### Benefits

- A mature, well-tested transactional engine handles atomicity and crash safety, instead of
  in-house file code.
- Node-API prebuilt binaries avoid rebuilding for each Electron release on amd64 and arm64.
- The file format is stable across the planned move to `node:sqlite`.
- SQLite leaves room for queryable data later (for example history), without another decision.

### Costs

- One runtime dependency (MIT licence) with a native binary.
- The API is synchronous on the main thread; latency must be measured (see above).
- The data is less inspectable than plain JSON files. The `sqlite3` CLI or an export command is
  needed for support.
- Packaging must prune the unused prebuilt binaries and sources (about 26 MB in total, mostly for
  platforms Skyhold does not ship).

## Alternatives Considered

### Versioned JSON documents with atomic file writes

No dependency, and human-readable. But atomic replace, fsync ordering and recovery would be
in-house code needing fault-injection tests.

### `node:sqlite` now

No dependency, but not yet stable in Electron's Node.js. The planned replacement.

### An embedded key-value database (for example LevelDB bindings)

It has the same native-binary cost as better-sqlite3, without SQLite's maturity, tooling or the
path to a built-in engine.
