# Skyhold

Skyhold is a local-first, touch-driven household dashboard for a large shared display, in
portrait or landscape: calendar, weather, timers, recipes, photos, music, lists and more, controlled by touch and
MQTT, and by voice with an assistant of your own. It runs as an Electron kiosk under sway on Debian or Raspberry Pi OS, takes its data from
plugins (Home Assistant, Mealie, Immich, Music Assistant, Audiobookshelf and others), and is
administered from a browser on the LAN.

## Status

v1 is built and in hardware qualification. See [the status page](docs/status.md) for what is
built, what still needs verifying on hardware, and known limitations.

## Quick start

```sh
scripts/setup-dev.sh  # Debian or WSL: system libraries, pnpm, dependencies and Electron
pnpm dev              # build and start the windowed shell
pnpm dev:ui           # or: the renderer in a browser, with an in-page core
pnpm lint && pnpm typecheck && pnpm test
```

Needs Node.js 26. Other systems: see [the environment guide](docs/environment.md). To install on
an appliance, see [the deployment guide](apps/shell/deploy/README.md).

## Documentation

- [User guide](https://chris-mcquiggan.github.io/Skyhold/) ([source](docs/guide/)): installing,
  setting up and using Skyhold
- [Design](docs/skyhold.md): requirements and architecture (canonical)
- [Status](docs/status.md) and [v1 qualification checklist](docs/qualification/v1.md)
- [Architecture decisions](docs/adr/)
- [Core contracts](packages/core/README.md): state paths, commands, bridge protocol
- [Capability catalog](docs/architecture/capabilities.md) and [plugin documents](docs/plugins/)
- [Admin remote](docs/architecture/admin-remote.md)
- [Environment](docs/environment.md) and [dependency register](docs/dependencies.yml)
- [Contributing](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md) and [agent instructions](CLAUDE.md)
- [Security policy](SECURITY.md) and [accessibility statement](ACCESSIBILITY.md)

## Licence

[AGPL-3.0-or-later](LICENSE), except the plugin SDK in [packages/sdk](packages/sdk), which is
[Apache-2.0](packages/sdk/LICENSE) so plugins can use any licence. Third-party licences are listed
in [LICENSES.json](LICENSES.json).

Skyhold is provided as is, without warranty of any kind, and its authors accept no liability for
any loss or damage arising from its use; see sections 15 and 16 of [the licence](LICENSE), and
sections 7 and 8 of the SDK's. It is not a safety or security system: do not rely on it for
alarms, locks or anything where a failure could cause harm.
