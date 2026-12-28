# Claude Code Instructions

## Project status

v1 is built and in hardware qualification: see [the status page](docs/status.md). Core contracts
(state paths, commands, placement rules) are in [packages/core/README.md](packages/core/README.md).

## Commands

| Command                              | Purpose                                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `scripts/setup-dev.sh`               | Debian/WSL setup: Electron libraries, pinned pnpm, `pnpm install`; `--check` reports only                  |
| `pnpm install`                       | Install the pinned tooling (pnpm version from `packageManager`) and Electron                               |
| `pnpm dev`                           | Build the renderer and shell, then start the windowed shell (dev-stub)                                     |
| `pnpm dev:ui`                        | Renderer in a browser with an in-page core (ADR-016); no Electron needed                                   |
| `pnpm --filter @skyhold/admin dev`   | Admin remote GUI with hot reload; forwards `/api` to a running hub (docs/environment.md)                   |
| `pnpm build`                         | Build `apps/ui` (Vite) and `apps/shell` (esbuild)                                                          |
| `pnpm typecheck`                     | `tsc`/`vue-tsc` in every package; must pass before finishing                                               |
| `pnpm test`                          | Every Vitest project (core, sdk, ui-kit, ui, shell); must pass                                             |
| `pnpm test:coverage`                 | The same run with V8 coverage: summary per package, HTML in `coverage/`; fails under 90% of lines (CI too) |
| `pnpm test:e2e`                      | Playwright Electron smoke suite; run `pnpm build` first; needs a display                                   |
| `pnpm package:deb`                   | Build `dist-deb/skyhold_<version>_<arch>.deb` after `pnpm build` (ADR-026)                                 |
| `sudo scripts/test-package.sh <deb>` | Install the package on a booted Debian 13 (CI does this): fresh, upgrade, source, remove                   |
| `pnpm format`                        | markdownlint, then format all supported files with Prettier                                                |
| `pnpm lint`                          | markdownlint, ESLint, Prettier check and dependency check; must pass                                       |
| `pnpm lint:md`                       | markdownlint only                                                                                          |
| `pnpm deps:report`                   | Regenerate `LICENSES.json` and check it against the dependency register                                    |
| `pnpm deps:check`                    | Fail if the register is incomplete or `LICENSES.json` is stale                                             |
| `pnpm deps:summary`                  | Print the commercial/open-source review table from the register                                            |

After editing any Markdown, YAML, JSON, TypeScript or Vue file, run `pnpm format` and then
`pnpm lint`, and fix any findings before reporting the work as done. After code changes also run
`pnpm typecheck` and `pnpm test`. Prettier owns layout; markdownlint
([config](.markdownlint-cli2.jsonc)) checks structure. The project rule
[SKY001](.markdownlint/no-lazy-list-continuation.cjs) rejects an unindented line directly after a
list item, which Markdown would otherwise absorb into that item. `pnpm format` runs markdownlint
first because Prettier would silently indent such a line into the bullet. When adding text after
a list, leave a blank line before it.

`docs/environment.yml` is validated against
[docs/environment.schema.json](docs/environment.schema.json) by the YAML extension in VS Code.
Update the schema with any structural change to the matrix.

## Where things live

| Need                                                                     | Read                                                                                                 |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| How to install, set up and use Skyhold (published to GitHub Pages)       | [docs/guide/](docs/guide/index.md); keep it in step with behaviour it describes                      |
| Requirements, architecture, glossary, roadmap, open questions            | [docs/skyhold.md](docs/skyhold.md) (canonical)                                                       |
| Wireframes and renders (illustrative; the design wins on any difference) | [docs/wireframes/](docs/wireframes/), [docs/renders/](docs/renders/)                                 |
| Why a decision was made                                                  | [docs/adr/](docs/adr/)                                                                               |
| Target OS, runtimes and external services                                | [docs/environment.yml](docs/environment.yml) (canonical), [docs/environment.md](docs/environment.md) |
| Runtime dependencies, licences and replacement notes                     | [docs/dependencies.yml](docs/dependencies.yml), generated `LICENSES.json`                            |
| Admin remote design (sign-in, operations, proxy, restore)                | [docs/architecture/admin-remote.md](docs/architecture/admin-remote.md)                               |
| Capability IDs                                                           | [docs/architecture/capabilities.md](docs/architecture/capabilities.md)                               |
| Provider-specific plugin behaviour                                       | `docs/plugins/<plugin>.md`, from [the template](docs/templates/plugins.md)                           |
| Hardware spike results                                                   | [docs/spikes/](docs/spikes/README.md)                                                                |
| Hardware and service checks (run by a person)                            | [docs/qualification/](docs/qualification/README.md)                                                  |
| What is built and what is unverified                                     | [docs/status.md](docs/status.md)                                                                     |
| Core contracts (state paths, commands, bridge protocol)                  | [packages/core/README.md](packages/core/README.md)                                                   |

## Documentation authority

- Treat [docs/skyhold.md](docs/skyhold.md) as the canonical product and architecture
  specification.
- Treat [docs/environment.yml](docs/environment.yml) as the source of truth for the environment
  matrix. Use [docs/environment.md](docs/environment.md) for human setup guidance and keep its
  summary aligned; generate the summary from YAML once project tooling exists.
- Architecture and plugin documents add detail. Accepted ADRs remain binding unless explicitly
  superseded. Do not resolve conflicts silently; update the relevant documentation and ADR.
- The design is intentionally not a complete implementation contract. Define data boundaries,
  schemas, and protocol details as implementation proceeds, and document them in the package or
  feature that owns them.

## Architectural rules

These rules summarise binding parts of the design; the linked sections are authoritative.

- `packages/core` imports nothing from Electron or Vue (design 3.2).
- Every action except direct drawing is a command in the registry. Channels (`ui`, `mqtt`,
  `voice`, `plugin`) may only invoke commands whose `exposure` includes them. Non-UI requests
  that need local confirmation stay pending until approved on the device (design 4.1, ADR-004).
  The one exception is admin remote operations: a separate API reachable only from the admin
  remote, never registered as commands (ADR-031).
- The core owns all authoritative state; the UI and plugins never hold or mutate it directly.
- Plugins cross only the versioned SDK boundary, request core commands only under explicit
  per-instance host grants, and cannot grant themselves access (design 5, ADR-002).
- Widgets bind to capabilities, never to a specific plugin (design 5.3).
- Every boundary fails soft with a supervised, renderable degraded state (design 9).
- Runtime dependencies are limited to the allowlist in design section 11; adding one needs a
  justification against that policy and an approved entry in
  [docs/dependencies.yml](docs/dependencies.yml), then `pnpm deps:report`. Bundled data and
  assets (filter lists, sounds, fonts) are registered the same way.
- Dates and times use Temporal and `Intl` without a polyfill or date library (ADR-007). UI strings
  go through `vue-i18n` without concatenation, and use logical CSS properties.
- Never write credentials or tokens to files, logs, fixtures or docs.

## Ask before

- Changing the approved v1 exposure table, including exposing any further command to MQTT.
- Weakening credential protection, or changing backup and restore behaviour.
- Reopening ADR-001 (a custom Home Assistant integration).
- Changing the approved admin remote's scope or security behaviour
  ([the design](docs/architecture/admin-remote.md), ADR-031).
- Building v2 or vx scope (for example annotate-anywhere). Voice and the avatar may ship in any
  release without holding up v1; their plugin document and ADRs still need approval.
- Implementing a plugin before its plugin document is approved. Draft the document from
  [the template](docs/templates/plugins.md) with status "Draft, awaiting approval" first.
- Moving an ADR from `Proposed` to `Accepted`, or adding a runtime dependency.
- Anything listed in [the open questions](docs/skyhold.md#15-open-questions) as needing approval.

## Implementation approach

- Inspect the existing repository and relevant documentation before making changes.
- Work incrementally against the roadmap and acceptance criteria in the canonical design, and
  keep [the status page](docs/status.md) current.
- Keep core, UI, shell, plugins, and platform-specific code within their documented boundaries.
- Follow [`.editorconfig`](.editorconfig) for indentation and line endings; do not set a shared
  tab display width.
- When adding commands, maintain the v1 exposure table and acceptance criterion in
  [the canonical design](docs/skyhold.md); plugin command requests require explicit host grants.
- For external integrations, consult current official documentation before relying on API or
  protocol details. Keep provider-specific behaviour in that provider's plugin documentation and
  keep shared capability contracts provider-neutral.
- When the user provides authorized Home Assistant WebSocket access, inspect the instance's
  entity/device metadata to tune visibility filtering. Treat returned data as environment data:
  do not write credentials or access tokens to files or logs, and do not invoke control services
  unless the user explicitly authorizes that action.
- Make reasonable implementation decisions without asking about routine technical details.
  Record consequential architectural decisions as ADRs (status `Proposed` until the user accepts
  them) using [the ADR template](docs/templates/adr.md). If a product requirement is genuinely
  ambiguous or conflicts with the canonical design, stop and request clarification.
- Add or update tests for behaviour introduced or changed. Run the smallest relevant checks, then
  report what was verified and any remaining gaps.
- Hardware-dependent behaviour (kiosk session, touch, pen, calibration, GPU, display power)
  cannot be verified from a development machine. Say so explicitly rather than claiming it works.
- Agent shells launched from an editor extension may set `ELECTRON_RUN_AS_NODE=1`; use the
  shell's `start` script, or clear it before running Electron directly.
- Follow the repository's existing package manager, scripts, formatting, and testing conventions.
  When those are not established yet, choose and document them with the change.

## Documentation

- Keep implementation documentation in the repository; do not rely on chat responses as the
  record of a decision or contract.
- Put schemas and protocol contracts alongside their owning package, and link to them from the
  relevant architecture or plugin document.
- Update directly affected documentation when behaviour or a contract changes.
- Keep open questions for unresolved product decisions or risks that require validation. Resolve
  details available in authoritative external documentation through research instead of leaving
  them as project questions.
