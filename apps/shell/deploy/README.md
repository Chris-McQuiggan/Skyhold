# Kiosk deployment

The appliance session in design 7.1: systemd starts sway on tty1 through `kiosk-session`, and
sway runs the shell with `--kiosk`, as the unprivileged `skyhold` user
([ADR-027](../../../docs/adr/ADR-027-sway-kiosk-compositor.md)). A hub is
installed from the `.deb` package
([ADR-026](../../../docs/adr/ADR-026-packaging-and-updates.md)), which sets the machine up itself: see
[Installing a release](#installing-a-release). The scripts here are for development hosts without it.

| File                                             | Purpose                                                                                                         |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| [skyhold-kiosk.service](skyhold-kiosk.service)   | The kiosk unit: runs `kiosk-session` on tty1 with the host settings from `/etc/skyhold/kiosk.env`               |
| [kiosk-session](kiosk-session)                   | Writes the locked-down sway configuration from those settings at each start, then runs sway                     |
| [host/setup-x86-host.sh](host/setup-x86-host.sh) | Prepares a Debian 13 amd64 host: packages, kiosk user, no suspend, journal cap, security updates, SSH, firewall |
| [host/sshd-skyhold.conf](host/sshd-skyhold.conf) | SSH: key-only for the admin user, from private (LAN) addresses only; no root or password login                  |
| [host/nftables.conf](host/nftables.conf)         | Firewall: SSH, the admin remote and the DLNA ports are reachable from private (LAN) addresses only              |
| [install-from-source.sh](install-from-source.sh) | Source installer: copies a built checkout to `/opt/skyhold/releases/<commit>` and writes the launcher           |
| [config.example.jsonc](config.example.jsonc)     | Template for `config.jsonc`: MQTT and every plugin instance, all documented and disabled                        |
| [secrets.example.env](secrets.example.env)       | Template for `/etc/skyhold/secrets.env`: every URL and secret variable, commented out                           |
| [kiosk.example.env](kiosk.example.env)           | Template for `/etc/skyhold/kiosk.env`: every display and session setting, commented out                         |

## Setting up a host

```sh
# once, as root (or with sudo), with the admin user's SSH key already in ~/.ssh/authorized_keys
sudo apps/shell/deploy/host/setup-x86-host.sh
# each release, as the developer, then root
pnpm install && pnpm build
sudo apps/shell/deploy/install-from-source.sh
# when the panel is attached and the hub should boot into the kiosk (disables the desktop);
# --transform is the panel's rotation in sway's clockwise terms. It refuses until a built app is
# installed, so the host never boots to a black screen.
sudo apps/shell/deploy/host/setup-x86-host.sh --transform 90 --enable-kiosk && sudo reboot
```

## Production configuration

How an appliance runs and where its settings live. The package of
[ADR-026](../../../docs/adr/ADR-026-packaging-and-updates.md) sets this up itself; on a development
host, the scripts here do it.

**From build to running hub.**

1. **Build.** Run `pnpm install && pnpm build` in the checkout.
2. **Install.** `sudo apps/shell/deploy/install-from-source.sh` copies the built checkout to
   `/opt/skyhold/releases/<commit>`. It then points `/opt/skyhold/app` at that copy and writes
   the launcher `/opt/skyhold/skyhold`. The previous release stays for a rollback
   (`sudo ln -sfn releases/<old> /opt/skyhold/app`).
3. **Run.** `skyhold-kiosk.service` runs that launcher as `skyhold`. It runs the installed
   copy, so rebuilding the checkout changes nothing until you install again and restart the unit.

`setup-x86-host.sh` prepares the machine itself and is run once. Rerun it after updating the
repository to refresh the unit, `kiosk-session` and the reference examples. Your settings are
kept.

**Settings files.** `setup-x86-host.sh` creates each file that does not exist yet from its
template, with every key documented and commented out. It never overwrites a file you have
edited. Current reference copies of all three templates go to `/etc/skyhold/examples/` on every
run.

| File                                       | Owner and mode   | Holds                                                                                                                                                                       |
| ------------------------------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/var/lib/skyhold/data/config.jsonc`       | `skyhold`, 0640  | Instance name, MQTT, plugin instances and their settings. Names the variables for URLs and secrets; never holds secrets.                                                    |
| `/etc/skyhold/secrets.env`                 | `root`, **0600** | The URL and secret variables that `config.jsonc` names, and `SKYHOLD_MQTT_PASSWORD`. **Plaintext on disk** ([ADR-028](../../../docs/adr/ADR-028-plaintext-secrets-env.md)). |
| `/etc/credstore.encrypted/skyhold.credkey` | `root`, 0600     | The credential store's wrapping key, sealed by `systemd-creds` (ADR-014). Created once; never replace it.                                                                   |
| `/etc/skyhold/kiosk.env`                   | `root`, 0644     | Display and session settings (see "Kiosk settings"). No secrets: every user can read it.                                                                                    |

`config.jsonc` is JSONC: JSON with `//` and block comments and trailing commas.

**Turning a plugin on**, for example Home Assistant:

1. Create a token for a dedicated hub user in that service.
2. Fill in its variables in `secrets.env`, with `sudo editor /etc/skyhold/secrets.env`. For
   Home Assistant, uncomment `HA_URL` and `HA_TOKEN`.
3. In `config.jsonc` (`sudo -u skyhold editor /var/lib/skyhold/data/config.jsonc`), set the
   instance's `"enabled"` to `true`, and uncomment the settings you want.
4. Apply with `sudo systemctl restart skyhold-kiosk`.

If something is wrong, **Apps** shows it under "Needs attention": a missing variable, or a setting
that is invalid or holds what looks like a secret. The hub still uses the rest of the file and
says what it uses instead; a mistake in `admin` keeps the admin remote off until it is fixed
([ADR-042](../../../docs/adr/ADR-042-partial-host-config.md)). Each plugin's settings are
described in its document under [docs/plugins](../../../docs/plugins/).

**Secrets.** Two ways, and the store wins when both supply the same credential (ADR-028):

- **The encrypted credential store (recommended,
  [ADR-014](../../../docs/adr/ADR-014-credential-storage.md)).** `credentials.bin` in the data
  directory, mode 0600, set from the admin remote (each instance's **Connection and keys**, and
  the Hub credentials page). Its data key is wrapped by
  `/etc/credstore.encrypted/skyhold.credkey`, which `setup-x86-host.sh` creates once with
  `systemd-creds encrypt` (TPM2 and host key, or the host key alone). The unit loads it with
  `LoadCredentialEncrypted=skyhold.credkey`. Never delete or replace that key: the hub could no
  longer read the store, and would keep the old file aside as `credentials.bin.<time>.unreadable`.
  Without the key, the hub stores credentials unencrypted (`credentials.json`) only after the
  administrator acknowledges it, or with `"credentials": { "allowPlaintext": true }` in
  `config.jsonc`, and shows "Credentials are stored unencrypted" under Settings › Status. When the
  key appears later, those entries are encrypted and the plaintext file is deleted.
- **`secrets.env`**, root-only but plaintext on disk, as a choice you make knowingly. Never put
  secrets in `config.jsonc` or `kiosk.env`.

**Back up** `config.jsonc`, `kiosk.env` and `secrets.env` together. `secrets.env` holds live
credentials, so keep that copy as private as the hub itself.

## The package and updates (ADR-026, ADR-032)

`pnpm build && pnpm package:deb` builds `dist-deb/skyhold_<version>_<arch>.deb`. Installing it
with `sudo apt-get install ./skyhold_<version>_<arch>.deb` creates the kiosk user, the
credential key, the admin remote certificate and the settings files that are missing, enables the
system helper's socket, and on first installation makes the kiosk the boot session once the app
runs. Releases are built and signed by the release workflow on a `v<version>` tag.

Once installed, the hub checks the official repository for releases daily; the admin remote's
**Updates** page can point it at a fork, and takes a token only if that repository is private
(`hub:updates` / `token`, a fine-grained token with Contents read-only access). It downloads and verifies a newer release, and **Settings › System ›
Updates** (or the admin remote) installs it through `skyhold-system`. On a development
host, `install-from-source.sh` installs the helper and its socket too.

### Before the first release (once)

Run these on a trusted machine, in a checkout of the repository that will publish releases. `gh`
is the GitHub CLI; on Forgejo, do the same in the repository's settings.

1. Create the signing key pair. The public key is written to `packaging/release-key.pub`; the
   private key is printed once and never saved:

   ```sh
   node scripts/release-keygen.mjs
   ```

2. Create the `release` environment if it does not exist yet:

   ```sh
   gh api --method PUT "repos/$(gh repo view --json nameWithOwner --jq .nameWithOwner)/environments/release"
   ```

   Do not run that command again for an existing environment; configure its tag restriction in
   GitHub settings below. To set the secret without clipboard utilities or a temporary file, run
   (for this checkout's repository, or give `owner/name`):

   ```bash
   bash scripts/set-release-secret.sh
   ```

   Paste the complete private key, including both PEM marker lines, at the hidden prompt. Press
   Enter on an empty line when finished. The script checks that the
   key is valid and matches `packaging/release-key.pub` before it updates the environment secret.

3. In the repository's settings on GitHub:
   - **Environments › release › Deployment branches and tags**: allow only tags matching `v*`;
   - **General › Releases**: turn on **Enable release immutability**.

4. Commit the public key:

   ```sh
   git add packaging/release-key.pub
   git commit -m "chore: release signing public key (ADR-026)"
   git push
   ```

5. If the repository is private, set an update token on each hub: a fine-grained personal access
   token limited to this repository with **Contents: read-only**, on the admin remote's
   **Updates** page.

Keep `packaging/release-key.pub` unchanged from then on. To rotate the key, a release signed with
the old key must carry the new public key ([ADR-026](../../../docs/adr/ADR-026-packaging-and-updates.md)).

The release workflow runs on GitHub Actions and on Forgejo Actions. On Forgejo, register runners
for both architectures and set the repository variables `RUNNER_AMD64` and `RUNNER_ARM64` to
their labels (CI uses `RUNNER_AMD64` too); add a `FORGE_TOKEN` secret if the automatic token cannot
write releases. Hubs read releases from GitHub only.

### Releasing from a fork

A fork cannot publish releases signed with the official key, and hubs installed from official
packages refuse a fork's releases. That is deliberate: only the key a hub was installed with can
change its software. To release a fork:

1. Follow [Before the first release](#before-the-first-release-once) in the fork: a new key pair,
   its public key committed in place of the official one, and the secret in the fork's `release`
   environment. Without the secret, the release workflow stops at its first step and says so.
2. Release as [below](#each-release), or with `--direct` if the fork's default branch is not
   protected. Its packages carry the fork's public key.
3. Install the fork's package once on each hub, then set the fork's repository on the admin
   remote's **Updates** page. From then on the hub accepts the fork's updates, and no longer the
   official ones.

Also set `repository.url` in the root `package.json` to the fork. The admin remote links it as
the source code, which the AGPL requires of a modified version that people use over a network.

### Each release

The default branch accepts changes only through pull requests, so a release takes two steps with
the root chore script, from a clean checkout of the default branch that matches the remote:

1. **Prepare.** The script sets the root package version on a new branch
   `chore/release-<version>`, commits it, pushes the branch and opens a pull request with the
   GitHub CLI (`gh`) when it is installed; otherwise open one yourself.

   ```sh
   pnpm chore:release 1.0.0
   ```

2. **Tag.** Once the pull request's checks pass and it is merged, any merge method, the script
   finds the commit on the remote's default branch that set the version, tags it and pushes the
   tag:

   ```sh
   git switch master && git pull
   pnpm chore:release 1.0.0 --tag
   ```

The tag starts the release workflow, which checks the tag, builds and tests both architectures,
signs `SHA256SUMS` and publishes the release.

Preview either step without changing anything, or keep it local:

```sh
pnpm chore:release 1.0.0 --dry-run
pnpm chore:release 1.0.0 --no-push
```

A repository without branch protection, such as a fork or a Forgejo repository, can release in
one step with `--direct`: it commits the version on the current branch, tags it and pushes both
(`--no-tag` leaves the tag out). Use `--no-pr` to push the release branch without opening a pull
request, `--remote <name>` to select a remote, `--base <branch>` for a default branch the remote
does not report, or `--message <text>` to change the commit message. Run
`pnpm chore:release -- --help` for the full usage.

A release candidate is version `1.0.0~rc1`, tagged `v1.0.0-rc1` (Git tags cannot contain `~`).
It is published as a pre-release, which hubs do not install.

### Installing a release

On any Debian 13 machine, new or with a source install:

```sh
gh release download v1.0.0 --repo OWNER/NAME --pattern '*_amd64.deb'
sudo apt-get install ./skyhold_1.0.0_amd64.deb
```

`OWNER/NAME` is the official repository or your fork; the packages are also on its Releases page.
Use `*_arm64.deb` on the Raspberry Pi 5. `gh` can run on another computer, with the file copied
over.

It asks two things: how the panel is turned, and a first password for the admin remote (empty keeps
the remote off). Then it sets the machine up and says what it did and what, if anything, you need to
do ([ADR-026](../../../docs/adr/ADR-026-packaging-and-updates.md)):

| Command                               | Purpose                                                      |
| ------------------------------------- | ------------------------------------------------------------ |
| `sudo skyhold-setup`                  | Set up again, after fixing something or connecting the panel |
| `sudo skyhold-setup --report`         | Show the last report again                                   |
| `sudo dpkg-reconfigure skyhold`       | Change the rotation or set the first password                |
| `sudo editor /etc/skyhold/setup.conf` | Turn parts of the setup off, then run it again               |
| `sudo apt-get remove skyhold`         | Remove it and give the desktop back. Data and settings stay  |

To install without questions, answer them beforehand:

```sh
echo 'skyhold skyhold/rotation select 90' | sudo debconf-set-selections
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y ./skyhold_1.0.0_amd64.deb
```

`setup-x86-host.sh` and `install-from-source.sh` are for development hosts without the package, and refuse
to run beside it.

## Troubleshooting

### Admin remote cannot be reached

The admin remote uses HTTPS on port 8443 by default. From another VLAN, open it by IP address,
for example `https://10.0.0.10:8443`; `.local` names use mDNS and usually do not resolve across
VLANs. The setup creates a self-signed TLS certificate, so a first visit can show a certificate
warning.

If the page does not load:

1. **Set the initial admin password if it was left blank during installation.** The remote stays
   off without it. Run this on the hub, set and confirm a password of at least 12 characters, and
   leave the rotation unchanged if prompted:

   ```sh
   sudo dpkg-reconfigure skyhold
   ```

2. **Check the TCP listener on the hub:**

   ```sh
   sudo ss -ltnp 'sport = :8443'
   ```

   Expect a listener on `*:8443`. If none appears after setting the password, inspect the kiosk
   service with `sudo journalctl -u skyhold-kiosk.service -b --no-pager`.

3. **Check connectivity from the client.** In Windows PowerShell:

   ```powershell
   Test-NetConnection 10.0.0.10 -Port 8443
   ```

   From Bash, use `/dev/tcp` (replace the example address with the hub's IP):

   ```bash
   if timeout 3 bash -c 'exec 3<>/dev/tcp/10.0.0.10/8443'; then
     echo 'TCP connection succeeded'
   else
     echo 'TCP connection failed'
   fi
   ```

   A failed TCP test points to routing or a firewall between the client and hub, or a host-side
   firewall rule. A successful test confirms TCP reachability, but the admin remote can still reject
   a client outside its allowed subnets.

4. **Allow the client VLAN in the admin remote.** The default `admin.allowFrom: ["local"]` permits
   only subnets on the hub's network interfaces. If the client is on another VLAN, add that
   VLAN's actual CIDR to `admin.allowFrom`, keeping `"local"`. For example, if the client VLAN is
   `10.0.1.0/24`, merge this into `/var/lib/skyhold/data/config.jsonc`:

   ```json
   { "admin": { "allowFrom": ["local", "10.0.1.0/24"] } }
   ```

   If the file already has an `admin` section, update its `allowFrom` property instead of adding
   a second section. Edit from the hub console or an allowed SSH session, then apply the change:

   ```sh
   sudo systemctl restart skyhold-kiosk.service
   ```

## Power, lid and idle

The hub is a wall appliance. In the kiosk, nothing suspends, logs out, locks or blanks, except the
hub's own dimming and display power (design 4.7), which the administrator sets in `displayPower`
in `config.jsonc` or from the admin remote. These values are checked on the x86 reference host.

| Layer             | Setting                                                                                                                                         | Effect                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| logind            | `HandleLidSwitch`, `HandleLidSwitchExternalPower` and `HandleLidSwitchDocked` = `ignore`; `IdleAction` = `ignore` (`setup-x86-host.sh`)         | Closing the lid does nothing, on battery, on mains or docked. No idle action.                       |
| logind (defaults) | `KillUserProcesses` = no; `StopIdleSessionSec` = infinity                                                                                       | No logout or session timeout                                                                        |
| systemd           | `sleep`, `suspend`, `hibernate`, `hybrid-sleep` and `suspend-then-hibernate` targets masked                                                     | Nothing can suspend the machine, not even the suspend key                                           |
| sway              | No `swayidle` or `swaylock`, and no idle, power-off or lid-switch rules in the generated configuration                                          | The output never blanks or locks. The laptop screen stays off with the lid open or closed           |
| The hub           | `displayPower`: dims, then turns the output off through `swaymsg output <name> power off`; presence or touch turns it on. Monitor control is vx | The output turns off after 5 minutes without presence (20 without touch, with no presence detector) |

The power button still shuts the machine down cleanly (logind's default `HandlePowerKey`).

A desktop session, while the desktop is still the boot default or for a maintenance login,
follows GNOME's settings. Where GNOME is installed, `setup-x86-host.sh` sets system-wide dconf
defaults in `/etc/dconf/db/skyhold.d/` (idle delay 0, no lock, no idle suspend), so the desktop
never blanks, locks or suspends either. A user who has changed one of these settings keeps their
own value.

**Lid check (not yet done on hardware).** To confirm the lid on a given host:

1. Start the kiosk (`sudo systemctl start skyhold-kiosk`), and wait until the hub shows on the
   panel.
2. Close the laptop lid for a minute, watching the panel, then open it.
3. Pass if the panel never blanked or flickered, the hub still responds to touch, and
   `sudo journalctl -u skyhold-kiosk --since -5min` shows no restart.

## Kiosk settings

`/etc/skyhold/kiosk.env` holds the host settings, which the unit loads and `kiosk-session`
turns into a sway configuration at every start ([template](kiosk.example.env), with every
setting). The setup script writes the file and keeps
existing values unless an option replaces them. The admin remote's **Kiosk** page also changes
these settings, except `SKYHOLD_COMMAND`, through the `skyhold-system` helper. It offers
only options the hardware reports. Each save is tested: unless the administrator keeps it, the
helper puts the previous file back after 90 seconds if the hub has not started, or 120 seconds
after it has. It rewrites only the keys that change, and keeps comments and every other line
([ADR-032](../../../docs/adr/ADR-032-system-helper.md)).

| Setting                     | Meaning                                                                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SKYHOLD_OUTPUT`            | Output that shows the hub, for example `HDMI-A-1`; every other output is turned off. The setup script picks the first connected external output, or uses `--output`.  |
| `SKYHOLD_TRANSFORM`         | Rotation of that output: `normal`, `90`, `180` or `270`, counted clockwise as sway does. A panel hung portrait with its normal bottom edge facing right is `90` (S6). |
| `SKYHOLD_MODE`              | Optional mode, for example `3840x2160@30Hz`; default is the output's preferred mode.                                                                                  |
| `SKYHOLD_SCALE`             | Optional output scale; default `1`.                                                                                                                                   |
| `SKYHOLD_TOUCH_CALIBRATION` | Optional libinput matrix in quotes, `"a b c d e f"`, for an offset correction only. Touch and pen follow the rotation through `map_to_output`.                        |
| `WLR_DRM_DEVICES`           | On a laptop with two GPUs, the one that drives the display outputs (written by the setup script).                                                                     |
| `SKYHOLD_EXIT_KEY`          | Maintenance escape hatch, `ctrl+shift+Escape` by default (written by the setup script); empty binds nothing. See below.                                               |
| `SKYHOLD_NOTICE`            | Optional one-line notice over the bottom of the screen, for verification runs. Unset in normal use.                                                                   |
| `SKYHOLD_SWAY_DEBUG`        | `1` keeps a sway log for each start, to catch a crash. Unset in normal use.                                                                                           |
| `SKYHOLD_COMMAND`           | The shell to run; default `/opt/skyhold/skyhold`. Not offered on the admin remote.                                                                                    |

Apart from the escape hatch, the generated configuration binds no keys, shows no bar, borders or gaps, disables Xwayland and
swaynag, hides an idle cursor, and makes every window fullscreen. When the shell exits, sway exits
too, and the unit restarts the session. VT switching (Ctrl+Alt+F*n*) stays available for
recovery at the console. `kiosk-session --print-config` prints the configuration without starting
sway, and the setup script checks it with `sway --validate` before enabling anything.

**Escape hatch.** Pressing `SKYHOLD_EXIT_KEY` on an attached keyboard ends the session.
`kiosk-session` exits 75, which the unit treats as a clean, deliberate stop: it does not restart
the kiosk. `kiosk-session --after-escape` then hands the screen back. On an appliance it starts a
console login on tty1 for maintenance. On a machine that also has a desktop display manager
enabled, it switches to the desktop session's VT instead. It never starts the console login
there, because Debian's gdm conflicts with `getty@tty1` and systemd would stop the desktop. The
kiosk comes back at the next boot or with `sudo systemctl start skyhold-kiosk`. The key is a host setting, not a UI setting.
The household cannot reach it without a keyboard, and setting it empty in `kiosk.env` removes
it.

To go back to the desktop: `sudo systemctl disable skyhold-kiosk && sudo systemctl enable gdm3`
and reboot. Application data is in `/var/lib/skyhold/data`.

**Logs.** sway runs the shell in the `skyhold` user's own session, so the hub's log (plugins,
MQTT, health) is under that user, not under the unit:

```sh
sudo journalctl _UID=$(id -u skyhold) -f                         # the hub's log
sudo journalctl _UID=$(id -u skyhold) | grep -E ' (WARN|ERROR) '  # problems only
sudo journalctl -u skyhold-kiosk                                 # the unit: start, stop, escape hatch
```

## Known behaviour on the reference host

Checked on an x86 laptop (Debian 13, sway, Electron 45) driving the reference panel, with a
desktop on another VT: the hub runs fullscreen in portrait (`SKYHOLD_TRANSFORM=90`) with the
laptop screen off and no bar, borders or desktop; touch lines up; the timer sound plays; no pointer
shows while drawing with the pen; the escape hatch ends the session without a restart and returns
to the desktop.

- **gdm and the console login.** On a machine with a desktop, a console login on tty1 would stop
  gdm, which conflicts with `getty@tty1`; hence `--after-escape`.
- **Pointers.** sway draws its own arrow for the pen, so the kiosk gives sway an invisible cursor
  theme; the shell hides its own pointer for pen and touch.
- **Two GPUs.** On a laptop with two GPUs the compositor must use the one that drives the outputs;
  setup writes `WLR_DRM_DEVICES` for the boot GPU into `/etc/skyhold/kiosk.env`.
- **First frame.** The compositor gives the window Electron's default 800x600 briefly before
  resizing it; the shell re-lays out on `resize`.
- **HDMI 1.4** drives a 4K panel at 30 Hz at most ([S5](../../../docs/spikes/S5-resource-budget.md)).
- **First start after switching to tty1** has crashed occasionally (a segfault, then exit 1); the
  automatic restart recovers. `SKYHOLD_SWAY_DEBUG=1` keeps a log per start to catch the cause.

Not yet verified: GPU flags per platform, and the output's recovery after the panel powers on.
