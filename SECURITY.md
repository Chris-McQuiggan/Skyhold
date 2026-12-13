# Security policy

## Supported versions

Only the latest release receives security fixes. A hub installed from the `.deb` checks for
releases daily and installs one from **Settings › System › Updates** or the admin remote; see
[the deployment guide](apps/shell/deploy/README.md#the-package-and-updates-adr-026-adr-032).

## Reporting a vulnerability

Report vulnerabilities privately through GitHub:
[Report a vulnerability](https://github.com/Chris-McQuiggan/Skyhold/security/advisories/new)
(the **Security** tab, then **Report a vulnerability**). Do not open a public issue, discussion
or pull request for a security problem.

Include what you can of:

- the Skyhold version and how it is installed (appliance `.deb`, desktop or from source);
- the component involved, such as the admin remote, MQTT bridge, a plugin or a web widget;
- steps to reproduce, and what an attacker gains.

Do not include real credentials, access tokens or private Home Assistant configuration in a
report. Use placeholders.

Skyhold is maintained by one person in their spare time, so there is no set response time. A
confirmed problem may be fixed in a release and published as a GitHub security advisory, which can
credit you if you wish.

## Scope

Skyhold is designed to run on a trusted home network. In scope:

- the admin remote, its sign-in and its API ([design](docs/architecture/admin-remote.md),
  [ADR-031](docs/adr/ADR-031-admin-remote.md));
- the MQTT bridge, command exposure and local confirmation;
- plugin isolation, grants and write confinement
  ([ADR-012](docs/adr/ADR-012-plugin-hosting.md)), and handling of plugin data;
- credential storage and encrypted backups ([ADR-014](docs/adr/ADR-014-credential-storage.md));
- the web widget content policy ([ADR-010](docs/adr/ADR-010-web-widget-content-policy.md));
- the `.deb` package, the `skyhold-system` helper and updates.

Out of scope are limitations already documented in
[the status page](docs/status.md#known-limitations-in-v1), such as unconfined plugin file reads,
and vulnerabilities in the services Skyhold connects to (Home Assistant, Mealie, Immich and
others), which belong with those projects.
