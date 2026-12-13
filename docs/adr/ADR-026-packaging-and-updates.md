# ADR-026: Debian Packages Released Through GitHub

## Status

Accepted

Date: 2026-11-23

## Context

Skyhold needs installation and updates for unattended appliances (Debian 13 and Raspberry Pi OS
Lite, amd64 and arm64). The hub runs as the unprivileged `skyhold` user under sway (ADR-027);
installing needs root, which only the `skyhold-system` helper has (ADR-032). There is no desktop
and nobody at a terminal. Debian already keeps the operating system updated through unattended
upgrades; this ADR covers Skyhold itself. Electron's `autoUpdater` does not support Linux. A
GitHub release asset must be under 2 GiB; Git rejects files over 100 MiB; an Electron package is
close to 100 MiB.

## Decision

### Packages

- One package, `skyhold`, for `amd64` and `arm64` as `skyhold_<version>_<arch>.deb`, assembled
  with `dpkg-deb` by [`scripts/package-deb.mjs`](../../scripts/package-deb.mjs) from the `pnpm build`
  output and that architecture's Electron. No packaging library.
- Version: the root `package.json` version; release tag `v<version>`. Release candidates use
  Debian's `~` ordering (`1.2.0~rc1`), tagged `v1.2.0-rc1` and published as pre-releases, which
  hubs never install.
- Contents: the application in `/opt/skyhold/app`, launchers `/opt/skyhold/skyhold` and
  `/opt/skyhold/skyhold-system`, `kiosk-session` in `/usr/libexec/skyhold`, units in
  `/usr/lib/systemd/system`, the release public key and settings templates in
  `/usr/share/skyhold`. The control file carries `Skyhold-Data-Versions` for rollback.
- `Depends` lists sway, PipeWire, nftables and the Electron runtime libraries from Debian.

### Machine setup

- **`skyhold-setup` does the host setup** at every install and upgrade, as its own service
  (an update from the hub runs inside the helper's sandbox, where `/home` and netfilter are out of
  reach): the kiosk user, settings files, credential key (created once, never replaced),
  certificate, output and GPU, security updates, firewall, SSH and the boot session. It is
  idempotent and ends with a report of what it did, kept and what the administrator must do, with
  the command (`sudo skyhold-setup --report`).
- **The administrator's choices win.** Existing settings are kept; a file it did not write, or
  that changed since, is left alone and reported; `/etc/skyhold/setup.conf` turns off any part;
  the boot session is set once.
- **Two debconf questions** (first install and `dpkg-reconfigure skyhold`): the panel's rotation
  and the admin remote's first password (may be empty, leaving the remote off; written to
  `secrets.env`, not kept by debconf).
- **Firewall:** its own nftables table, `inet skyhold`, which only ever replaces itself and
  reads the admin and cast ports from `config.jsonc`.
- **SSH is limited only where that cannot lock anyone out:** not without a key, not while someone
  is connected from outside the LAN, not if a password was used in 30 days.
- **Never a black screen:** the desktop's sign-in screen is turned off only once the app runs as
  the kiosk user and sway accepts the display settings. Removing the package restores it.
- Suspend, lid and journal settings are drop-ins under `/usr/lib/systemd`. The source installers
  for development hosts (`setup-x86-host.sh`, `install-from-source.sh`) refuse to run while the
  package is installed, and the package takes over a source install.

### Releases

- A workflow on a `v*` tag ([`release.yml`](../../.github/workflows/release.yml)) first checks
  that the repository has a signing key, then builds both architectures on their own runners and
  runs the checks. Each adds its package to a draft release; the last job downloads them, writes
  and signs `SHA256SUMS` (Ed25519, [`sign-release.mjs`](../../scripts/sign-release.mjs)), adds
  the sums and signature, and publishes the release
  ([`forge-release.mjs`](../../scripts/forge-release.mjs), for GitHub or Forgejo). Hubs never see
  a draft.
- Immutable releases are on (GitHub), so a published release cannot change.
- A fork releases with its own key pair; a hub follows a fork only after that fork's package is
  installed once ([deployment guide](../../apps/shell/deploy/README.md#releasing-from-a-fork)).
- The private key is the `RELEASE_SIGNING_KEY` secret of a `release` environment that only tag
  workflows can use; the public key is `packaging/release-key.pub` and ships in the package.
  Verification uses Node.js `crypto.verify`. To rotate, a release signed with the old key carries
  the new public key. `pnpm chore:release <version>` prepares a release through a pull request, and
  `pnpm chore:release <version> --tag` tags the merged commit; the
  [deployment guide](../../apps/shell/deploy/README.md#each-release) covers key setup.

### Updates on the hub

The updater is [`apps/shell/src/system/updater.ts`](../../apps/shell/src/system/updater.ts);
configuration is `updates.repository`, `updates.check` and `updates.quietHour` in `config.jsonc`.

1. **Source:** the official repository unless `updates.repository` names another, such as a fork.
   The admin remote's Updates page changes it, and the next check uses it. A token is needed only
   for a private repository: a fine-grained token with **Contents: read-only** on it, stored as
   the credential `hub:updates` / `token` (ADR-014) and sent only to `api.github.com`. Whatever
   the source, a release must be signed with the key this hub was installed with, so a hub
   follows a fork only after that fork's package has been installed once.
2. **Check** once a day and on demand: the latest release (drafts and pre-releases excluded),
   reported with its notes. A failed check never blocks the hub. Run from source (`pnpm dev`),
   the shell checks only on demand unless `updates.check` is `true`.
3. **Download** the package for this architecture with the sums and signature into
   `/var/lib/skyhold/updates`, and verify both; asset downloads follow GitHub's redirect without
   the token.
4. **Install:** UI-only `system.update` (settings PIN when set; not on MQTT) asks the helper for
   `update.install`. The helper checks signature and hash again with the system's public key,
   refuses anything not newer, and runs `apt-get install --no-remove` non-interactively.
5. **Rollback:** the helper keeps the previous verified package; UI-only `system.rollback`
   reinstalls it, offered only when that version can read the current data versions (ADR-009).
   Otherwise going back needs a backup restore.
6. Automatic installation in a quiet hour is a setting, off by default.

## Consequences

### Benefits

- Releases live next to the code, with no separate server.
- The hub accepts only packages signed by the project's key from releases that cannot change, and
  the root helper repeats the checks.
- Installing is one command and two answers; every other change is reported and can be turned
  off.

### Costs

- Updates do not come from `apt upgrade`; the hub has its own small updater.
- The signing key must be kept and rotated. A fork releases with its own key pair, and its
  users install its package once before its updates are accepted.
- arm64 builds use GitHub's arm64 runner minutes.
- The package changes more of the machine than a typical package; each change is reported.

## Alternatives Considered

### An apt repository on GitHub Pages or in a branch

Standard `apt upgrade`, but each ~100 MiB package pushes against Git's file limit and Pages' 1 GB
site limit, and every release adds to history. Worth revisiting with external hosting.

### `electron-updater`, Flatpak or snap

A dependency outside the allowlist built around AppImage and desktop privilege prompts; or extra
daemons and sandboxes that do not fit a kiosk with a root helper.

### Relying only on GitHub's release attestation

Needs `gh` or a Sigstore verifier on the hub. The attestation is still produced and can be checked
by hand.
