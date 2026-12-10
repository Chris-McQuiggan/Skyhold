# ADR-003: Electron Defines the Host Platform

## Status

Accepted

## Context

Skyhold requires:

- Embedded web applications.
- Multi-window rendering.
- Hardware acceleration.
- Linux kiosk deployment.
- Touch support.
- A TypeScript-based development environment.
- An appliance-style Linux kiosk session without a desktop shell.

## Decision

Skyhold will use Electron as the application host.

The core architecture will remain independent of Electron where practical.

Electron is treated as an implementation detail of the shell layer rather than the application itself.

On Linux appliances, systemd starts a Wayland kiosk compositor, which launches the Electron
application. The compositor is sway in a locked-down kiosk configuration
([ADR-027](ADR-027-sway-kiosk-compositor.md)). Development desktops run the app windowed and need no kiosk compositor.

## Consequences

### Benefits

- Mature Chromium runtime.
- Strong support for embedded web applications.
- Excellent TypeScript ecosystem.
- Cross-platform development environment.
- A minimal kiosk session without a general-purpose desktop.

### Costs

- Larger runtime footprint.
- Chromium update management.
- Additional memory usage compared with native frameworks.
- Kiosk behavior and device integration require qualification on native Linux hardware.

## Alternatives Considered

### Tauri

Rejected due to immature support for several required web-view scenarios.

### Native Desktop Frameworks

Rejected due to slower development velocity and reduced web integration capabilities.

### Browser-Based Application

Rejected because kiosk deployment and plugin isolation requirements become more difficult to manage.
