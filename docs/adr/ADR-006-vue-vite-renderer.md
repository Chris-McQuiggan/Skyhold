# ADR-006: Vue 3 and Vite for the Renderer

## Status

Accepted

## Context

Skyhold is an installed Electron kiosk application with a local renderer, not a server-rendered
website. The UI needs a small, maintainable component system that works with the TypeScript core
and can run without a web application server.

## Decision

Use Vue 3 and TypeScript for the renderer, with Vite as the development and build tool. Build
Skyhold's components in-house on CSS design tokens. Vue was chosen for the maintainer's
familiarity and its fit for the renderer's requirements.

## Consequences

- The renderer remains a client-side application packaged with the Electron shell.
- The project owns its layout, navigation and design-system primitives.
- A future requirement for server rendering or substantially different navigation needs a new
  decision rather than introducing a framework by default.

## Alternatives Considered

### React and Svelte

Both were considered. Vue was preferred for the maintainer's familiarity and its fit for the
renderer's requirements.

### Nuxt

Considered, but its server-rendering and application-routing features are not needed for the
packaged Electron renderer. A router and Vuetify are also not required for the initial application.
