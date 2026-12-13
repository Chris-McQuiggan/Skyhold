# Contributing

## Start with the project docs

- Read the [design](docs/skyhold.md) and the [agent instructions](CLAUDE.md), which also hold
  the project's working rules for people.
- The design owns product and architecture requirements. Supporting documents add detail; accepted
  ADRs record rationale.
- If a requirement is unresolved or conflicts with an accepted decision, raise it rather than
  silently choosing a direction.
- Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md). Report security problems
  privately as [the security policy](SECURITY.md) describes, never in a public issue.

## Changes

- What Skyhold includes is the maintainer's decision. A request or contribution may be declined
  without a reason.
- Add or update focused tests for changed behaviour. `pnpm lint`, `pnpm typecheck` and
  `pnpm test` must pass.
- Update the document that owns a detail and link to it from others instead of copying it. Docs
  describe the current behaviour; record the reason for a decision in its ADR, not as history in
  the docs.
- Record consequential architecture decisions in an ADR from [the template](docs/templates/adr.md),
  marked `Proposed` until the maintainer accepts it.
- `docs/environment.yml` is the canonical environment matrix; keep `docs/environment.md` aligned.
- New runtime dependencies need an approved entry in [the register](docs/dependencies.yml).

## Licence

Skyhold is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE); the
plugin SDK in `packages/sdk` is licensed under [Apache-2.0](packages/sdk/LICENSE). By submitting a
contribution you agree to license it under the licence of the files it changes. If you run a
modified hub that other people use over a network, point `repository.url` in the root
`package.json` at your source: the admin remote links it on every page.

## Formatting

Follow [`.editorconfig`](.editorconfig) for indentation and line endings. Prettier formats
Markdown, YAML, JSON, TypeScript and Vue; markdownlint checks Markdown structure. Run `pnpm format`
and `pnpm lint` before committing. In VS Code, the recommended extensions format on save and show
findings as you type.

Do not commit credentials, access tokens or private Home Assistant configuration.
