# ADR-013: Testing Strategy and Portable CI

## Status

Accepted

Date: 2026-11-22

## Context

Skyhold needs automated checks that run on a development machine and in CI, plus on-hardware
verification that cannot be automated from a development machine. Each tool should be used only
where it pays off. CI runs on GitHub and should stay portable to a self-hosted Forgejo with
Forgejo Runner.

Constraints:

- Playwright's Electron support (`_electron.launch`) is documented as
  [experimental](https://playwright.dev/docs/api/class-electron).
- [Forgejo Actions](https://forgejo.org/docs/latest/user/actions/overview/) reads
  `.forgejo/workflows`, and falls back to `.github/workflows` when that directory is absent. It
  aims to be familiar to GitHub Actions users, not fully compatible. Actions not mirrored by the
  Forgejo instance need full URLs.
- GitHub's arm64 standard runners use the plan's included minutes.

## Decision

### Test layers

| Layer                | Tool                                        | Scope                                                                                                                                                                     |
| -------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit and integration | Vitest                                      | `packages/core` headless (commands, exposure, confirmation, timers, notifications, store), SDK protocol, plugins against recorded or fake providers                       |
| Components           | Vitest with Vue Test Utils and happy-dom    | `ui-kit` primitives, widgets, i18n rendering, RTL-safe layout snapshots where useful                                                                                      |
| Electron end-to-end  | Playwright `_electron`                      | A thin smoke suite on the windowed shell with the `dev-stub` adapter: boot, open and close widgets, fail-soft tiles, locale switch, MQTT round-trip against a test broker |
| Hardware acceptance  | Written checklists in `docs/qualification/` | Kiosk boot, touch, pen, calibration, display power, audio and doorbell timings on the real panel and hosts                                                                |

- The end-to-end suite stays small, because Playwright's Electron support is experimental and
  slow. Behaviour is pushed down to Vitest wherever the core can test it headless.
- Cucumber is not used for now. The acceptance criteria that matter most need hardware, and a
  Gherkin layer would add maintenance for one maintainer without changing what is verified.
  Revisit if non-developers start writing acceptance scenarios.
- An architecture test (a Vitest dependency-graph check) enforces that `packages/core` imports
  nothing from Electron or Vue.
- MQTT integration tests run against a real Mosquitto with the documented ACL
  (`mqtt-broker.test.ts`). CI installs it from the distribution and requires it
  (`SKYHOLD_REQUIRE_MOSQUITTO`); elsewhere the test is skipped unless Mosquitto is installed.
  It is never bundled.

### CI

- Workflows live in `.github/workflows/`, so GitHub runs them and Forgejo falls back to them
  without changes. Do not create `.forgejo/workflows/` while both are in use, because Forgejo would
  then ignore `.github/workflows/`.
- Portability rules: use only `actions/checkout` and `actions/setup-node`, which Forgejo mirrors.
  Install pnpm in a shell step at the version in `package.json` `packageManager`, not through a
  third-party action. No artifact or release actions (the v4 artifact actions refuse to run on
  Forgejo): releases pass packages through a draft release with
  [`forge-release.mjs`](../../scripts/forge-release.mjs), which speaks both forges' APIs. Runner
  labels default to GitHub's and come from the repository variables `RUNNER_AMD64` and
  `RUNNER_ARM64` when set.
- On every pull request and every push to `master` (amd64; feature branches run once a pull
  request is open): install with a frozen lockfile, lint, typecheck, Vitest with coverage (at
  least 90% of lines, reported per package in the job summary), licence report check, and the Electron smoke
  suite under a virtual display.
- Only on demand or for a release (arm64, to save included minutes): build and package for arm64.
- Hardware checklists are run by a person, not CI, and recorded in the spike and qualification
  documents. Package installation is tested on a booted Debian 13 in CI
  (`scripts/test-package.sh`).

## Consequences

### Benefits

- Fast, deterministic tests cover most behaviour, because the core is headless by design.
- One workflow definition serves GitHub now and Forgejo later.
- The CI minutes spent fit within GitHub Free for a single-maintainer project.

### Costs

- The end-to-end suite depends on an experimental Playwright API, and may need maintenance on
  Electron upgrades.
- A self-hosted Forgejo runner needs an arm64 host for arm64 packaging. A Raspberry Pi 5 can serve
  as the runner.
- Hardware-dependent behaviour still relies on manual checklists.

## Alternatives Considered

### Cucumber/Gherkin for acceptance criteria

Deferred, for the reasons above.

### WebdriverIO for Electron

A viable option, but Playwright covers the thin smoke-test need.

### Separate GitHub and Forgejo workflow files

Rejected. They would drift apart. The fallback lets one file serve both until a move is final.
