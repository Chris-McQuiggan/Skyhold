# ADR-017: Workspace Toolchain

## Status

Accepted. Convention is preferred where its overhead is low, because the workspace is open
source.

Date: 2026-11-22

## Context

The project is a pnpm workspace (design 3.3). The design fixes Vue 3, TypeScript, Vite, Vitest and
Playwright (ADR-006, ADR-013) but not how packages are built, which TypeScript release to use,
or how the Electron main process is bundled.

Constraints:

- TypeScript 7.0 (the native port) is the `latest` release. `vue-tsc` 3.3.14 fails with it
  (`ERR_PACKAGE_PATH_NOT_EXPORTED` for `typescript/lib/tsc`), and
  `typescript-eslint` 8 supports TypeScript below 6.1. TypeScript 6.0.3 works with both and
  includes the Temporal type definitions.
- Electron 45 no longer downloads its binary during `pnpm install`; the package provides an
  `install-electron` command instead.
- Electron 45.2.3 bundles Chromium 156 and Node.js 24.22.2. Temporal is available in the main
  process as well as the renderer (the check ADR-007 asked for).

## Decision

- **Workspace packages are consumed as TypeScript source** (the "internal packages" or
  just-in-time pattern common in pnpm and Turborepo monorepos). `packages/*` export
  `src/index.ts` and have no build step. If a package is ever published on its own, it gains a
  build step then. Vite bundles them into the renderer, esbuild into the shell, and
  Vitest runs them directly. `tsc --noEmit` (or `vue-tsc`) type-checks each package.
- **TypeScript 6.0** across the workspace until `vue-tsc` and `typescript-eslint` support
  TypeScript 7.
- **Shell bundling with esbuild**: the main process as an ES module, the preload as CommonJS
  (sandboxed preloads cannot be ES modules). Electron and native modules stay external.
- **Electron 45.2.3**, the newest release at least two weeks old, meeting the Chromium 144
  minimum. The shell's `postinstall` runs `install-electron`, so `pnpm install` leaves a runnable
  shell.
- **Versions are pinned exactly** and chosen at least two weeks after release.
- **Prettier formats TypeScript and Vue** as well as documentation, with the repository's
  `.editorconfig`.
- **ESLint** (flat config, `@eslint/js`, `typescript-eslint` and `eslint-plugin-vue` recommended
  rules, no stylistic rules) runs in `pnpm lint`, as most open-source TypeScript and Vue projects
  expect.
- **Scripts**: `pnpm dev` (build and start the windowed shell), `pnpm dev:ui` (renderer with the
  in-page core, ADR-016), `pnpm build`, `pnpm typecheck`, `pnpm test` (every Vitest project) and
  `pnpm test:e2e` (the Electron smoke suite, after `pnpm build`).

## Consequences

### Benefits

- No package build ordering or stale `dist` folders between workspace packages.
- Fast builds: esbuild for the shell, Vite for the renderer.
- Type checking works for Vue single-file components today.

### Costs

- The project does not get TypeScript 7's faster checker until `vue-tsc` catches up.
- Packages cannot be published or consumed outside the workspace without adding a build step.
- Running Electron needs its system libraries (GTK 3, NSS, ALSA, GBM). Minimal Debian and WSL
  installs lack them; see [the environment guide](../environment.md).

## Alternatives Considered

### Project references with emitted declarations

More conventional for libraries, but adds build ordering for no benefit inside one
workspace.

### electron-vite or electron-forge

They bundle main, preload and renderer together, but add a framework layer and dependencies that
the small shell does not need.
