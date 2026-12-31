# Development and Production Environment

**Status:** Planned baseline, not yet validated by an implementation or hardware test.
The [environment matrix](environment.yml) is the source of truth for target platforms and
qualification requirements; it is not an installer manifest. The table below is a human-readable
summary and should stay in sync with the YAML. Its system dependency entries are categories, not
package names. Define and verify exact packages for both target architectures when the Electron
application and installer exist; generate the Markdown table from YAML once project tooling is
available.

## Supported environment matrix

| Use                    | OS and version                                        | Architecture | Notes                                                                                             |
| ---------------------- | ----------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------- |
| Reference development  | Debian 13 (Trixie)                                    | amd64        | Linux is the reference environment for Electron and kiosk work.                                   |
| Optional development   | Windows 11 with WSL2 and Debian 13                    | amd64        | Suitable for core and UI work. Validate Electron, Wayland, device access and packaging on Linux.  |
| Optional development   | Windows 11 (native)                                   | amd64        | Core and UI work only, with the windowed shell and `dev-stub` adapter. Never a production target. |
| Raspberry Pi appliance | Raspberry Pi OS Lite, 64-bit, Debian 13 base          | arm64        | Raspberry Pi 5. Qualify on the device when available; non-blocking for v1 (design section 13).    |
| x86 appliance          | Debian 13 (Trixie), minimal install without a desktop | amd64        | Kiosk deployment using sway and systemd.                                                          |

Raspberry Pi 4 is a best-effort candidate only. It is not a v1 support target or acceptance
requirement; performance at 4K is expected to be constrained. Raspberry Pi 5 and amd64 are the
reference targets.

Use the latest security-updated point release within Debian 13. Debian 13.7 was current when
this baseline was recorded; do not pin production systems to that point release. Confirm the
Raspberry Pi OS image's Debian base and supported Raspberry Pi 5 status when selecting an image.

## Development setup

### Linux reference

On Debian 13 (native or WSL2), `scripts/setup-dev.sh` does steps 3 to 5 below for you: it
installs Electron's runtime libraries (with `sudo`), installs the pinned pnpm, runs
`pnpm install` and checks that Electron can start. Install Node.js 26 first. Use
`scripts/setup-dev.sh --check` to see what is missing without changing anything.

1. Install Debian 13 amd64 and apply current security updates.
2. Install Git, Node.js 26 LTS, Python 3, and a C/C++ build toolchain (`make`, `g++`, and
   `pkg-config`). Native Node modules and Electron tooling may need compiler tools.
3. Install the exact pnpm version declared in the root `package.json` `packageManager` field.
   Keep that version consistent with CI and lockfile generation.
4. From the repository root, install dependencies using the committed lockfile and the package
   manager's frozen-lockfile mode (`pnpm install --frozen-lockfile`). The shell's `postinstall`
   downloads the Electron binary.
5. To run the windowed shell, install Electron's runtime libraries. On Debian 13:
   `sudo apt install libgtk-3-0t64 libnss3 libgbm1 libasound2t64 libpulse0 libxss1 libxkbcommon0`, plus a
   font package such as `fonts-dejavu-core` on minimal installs.
6. Use the repository scripts: `pnpm dev` builds and starts the windowed shell, `pnpm dev:ui`
   runs the renderer in a browser against an in-page core (add `?assistant` to the address for a stand-in
   voice assistant that keeps talking, or `?satellite` for one that the hub is the satellite of), and `pnpm lint`, `pnpm typecheck`,
   `pnpm test` and `pnpm test:e2e` run the checks (see `CLAUDE.md`).

Host settings that are not edited on the display live in `config.jsonc` in the app data
directory (on Linux `~/.config/@skyhold/shell/`, or `SKYHOLD_DATA_DIR`). `config.jsonc` is JSON
with comments and trailing commas. It never holds
credentials. [config.example.jsonc](../apps/shell/deploy/config.example.jsonc) lists every
setting. On an appliance the file is `/var/lib/skyhold/data/config.jsonc`, and secrets go in
`/etc/skyhold/secrets.env`; see the deploy README,
[Production configuration](../apps/shell/deploy/README.md#production-configuration). Example:

```json
{
	"instanceId": "kitchen",
	"mqtt": {
		"url": "mqtt://homeassistant.local:1883",
		"username": "skyhold",
		"alarmAllowlist": ["homeassistant"],
		"allowUnidentifiedAlarms": false
	}
}
```

Plugin instances go in the same file. Settings and secrets can be named by environment
variable, so nothing sensitive is stored. For the Home Assistant plugin with the variables in a
dev env file (`set -a; . ~/.config/skyhold/dev.env; set +a; pnpm dev`):

```json
{
	"plugins": [
		{
			"instanceId": "ha",
			"plugin": "home-assistant",
			"settingsFromEnv": { "url": "HA_URL" },
			"credentialsFromEnv": { "token": "HA_TOKEN" },
			"settings": {
				"weather": "weather.forecast_home",
				"calendars": ["calendar.family"],
				"presence": ["binary_sensor.kitchen_motion"]
			}
		}
	]
}
```

The other plugins follow the same pattern. Each instance reads its server URL and its secret
from variables named in `config.jsonc`; put the values in the env file, never in `config.jsonc`:

| Plugin (`plugin`) | Credential name                                                                          | Where to create it                                                                                                                                | URL                                |
| ----------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `home-assistant`  | `token`                                                                                  | Home Assistant › your profile › Security › Long-lived access tokens                                                                               | `http://homeassistant.local:8123`  |
| `mealie`          | `token`                                                                                  | Mealie › user profile › API tokens (`/user/profile/api-tokens`)                                                                                   | `https://recipes.example.lan`      |
| `uk-transit`      | `railKey`, `stationsKey`, `serviceIndicatorKey`, `incidentsKey`, `tflKey` (all optional) | [Rail Data Marketplace](https://raildata.org.uk/) › each product's **Specification** tab; [TfL API portal](https://api-portal.tfl.gov.uk/)        | None; product URLs in settings     |
| `immich`          | `apiKey`                                                                                 | Immich › Account settings › API keys                                                                                                              | `https://photos.example.lan`       |
| `music-assistant` | `token`                                                                                  | Music Assistant › Settings › Profile › long-lived token                                                                                           | `http://music.example.lan:8095`    |
| `audiobookshelf`  | `apiKey`                                                                                 | Audiobookshelf › Settings › API Keys, one per person (not an admin)                                                                               | `https://books.example.lan`        |
| `seneschal`       | `token`                                                                                  | Seneschal › Display clients › Pair: part of the pairing code, with the `url` and the `fingerprint` ([format](plugins/seneschal.md#configuration)) | `wss://seneschal.example.lan:8765` |

```json
{
	"plugins": [
		{
			"instanceId": "mealie",
			"plugin": "mealie",
			"settingsFromEnv": { "url": "MEALIE_URL" },
			"credentialsFromEnv": { "token": "MEALIE_TOKEN" }
		},
		{
			"instanceId": "immich",
			"plugin": "immich",
			"settingsFromEnv": { "url": "IMMICH_URL" },
			"credentialsFromEnv": { "apiKey": "IMMICH_API_KEY" }
		},
		{
			"instanceId": "music",
			"plugin": "music-assistant",
			"settingsFromEnv": { "url": "MA_URL" },
			"credentialsFromEnv": { "token": "MA_TOKEN" },
			"settings": { "roomPlayer": "<Music Assistant player id>" }
		}
	]
}
```

Use a dedicated account for the hub in each service, with only what it needs (see each plugin
document's recommended setup). Further settings are in each plugin document: for example the Home
Assistant plugin's `todo`, `doorbells`, `cameras` and `entities`, Mealie's `recipesFrom` and
`lists`, and Music Assistant's `hubPlayer`, `roomPlayer`, `allowedPlayers` and `maxVolume`. A
Home Assistant doorbell also needs the grant `"grants": ["notify.raise:interrupt"]` on its
instance. An instance whose variables are not set reports what is missing under **Apps**.

If a plugin is not working, **Apps** shows it under "Needs attention" with the reason and a
Retry button, and the Apps icon carries a warning mark.

The broker password comes from the credential store (`hub:mqtt` / `password`, ADR-014), else
`SKYHOLD_MQTT_PASSWORD`. `SKYHOLD_MQTT_URL`, `SKYHOLD_MQTT_USERNAME` and
`SKYHOLD_INSTANCE_ID` override the file.

**Broker access control.** The alarm allowlist trusts the topic a request arrives on: a request
on `skyhold/<id>/from/<user>/...` counts as `<user>`'s
([ADR-018](adr/ADR-018-mqtt-client-identity.md)). Without an access control list, every user of
the broker can publish under every other user's `from/` topic, so any client (a Zigbee bridge, a
phone) could raise an interrupt as `homeassistant`. With Home Assistant's Mosquitto add-on (from
its [documentation](https://github.com/home-assistant/addons/blob/master/mosquitto/DOCS.md)):

1. In the add-on's configuration, set `customize` to `active: true` and `folder: mosquitto`.
2. Create `/share/mosquitto/acl.conf` containing `acl_file /share/mosquitto/accesscontrollist`.
3. Create `/share/mosquitto/accesscontrollist`. Once it exists, a user not listed in it gets
   nothing, so list every user that connects to the broker. Home Assistant needs `homeassistant`
   and `addons` to keep full access. For a hub whose `instanceId` is `kitchen` and whose broker
   user is `skyhold`:

   ```text
   user addons
   topic readwrite #

   user homeassistant
   topic readwrite #

   user skyhold
   topic read skyhold/#
   topic readwrite skyhold/kitchen/status
   topic readwrite skyhold/kitchen/state/#
   topic readwrite skyhold/kitchen/timers/#
   topic readwrite skyhold/kitchen/event/#
   topic readwrite skyhold/kitchen/reply/#
   topic readwrite skyhold/kitchen/ha/#
   topic readwrite homeassistant/#

   # Every other user, for example a Zigbee bridge, with what it uses today:
   user zigbee2mqtt
   topic readwrite zigbee2mqtt/#
   topic readwrite homeassistant/#

   # Each user may publish requests only under its own name.
   pattern write skyhold/+/from/%u/#
   ```

   Replies go to the response topic each request names. Give the hub's user write access to the
   response topics your automations use (for example `topic write automations/reply/#`).

4. Restart the add-on. Check it with the [v1 checklist's](qualification/v1.md#7-mqtt) check 7.7:
   a user publishing under another user's `from/` topic must get no reply. The add-on's
   documentation does not say whether `pattern` lines with `%u` work; if 7.7 still fails, replace
   the pattern with one `topic write skyhold/+/from/<user>/#` line under each user.

**The add-on does not enforce this list in version 7.1.** With add-on 7.1.3 (Mosquitto 2.1.2),
the broker loaded the list, but a user it did not grant could still read and
publish anywhere, including under another user's `from/` topic. The add-on's authentication
plugin allows each request before Mosquitto's own list is consulted
([home-assistant/addons#4721](https://github.com/home-assistant/addons/issues/4721)). Until
that is fixed, the allowlist is only as strong as the set of users who can log in to the broker:
give broker logins only to clients you trust to raise alarms, or use a broker that enforces its
list.

**Leave `customize` off on add-on 7.1.** The list protects nothing there, so switch it on only
on an add-on version that fixes #4721, and then check 7.7.

**Credentials on a development machine.** Without a desktop keyring (WSL has none), the store
needs the plaintext acknowledgement before it saves anything: give it from the admin remote's
Hub credentials page, or set `"credentials": { "allowPlaintext": true }` in `config.jsonc`.
Variables from the environment keep working without it.

**The admin remote in development** ([ADR-031](adr/ADR-031-admin-remote.md)). It needs two
things, and without either it does not listen on port 8443:

- An initial password, in the variable `SKYHOLD_ADMIN_PASSWORD` (or the one named by
  `admin.initialPasswordFromEnv`). Without it the remote stays off.
- A TLS certificate. The default `"tls": "self-signed"` reads `cert.pem` and `key.pem` from
  `/etc/skyhold/admin-tls/`, which only the `.deb` package creates. On a development machine,
  point `SKYHOLD_ADMIN_TLS_DIR` at a pair of your own. If the files cannot be read, the remote
  is `failing` with reason `certificate`, and the server process never starts.

Create a development certificate once, outside the repository:

```sh
mkdir -p ~/.config/skyhold/admin-tls
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -days 365 -subj /CN=localhost -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -keyout ~/.config/skyhold/admin-tls/key.pem \
  -out ~/.config/skyhold/admin-tls/cert.pem
```

Then add both variables to the dev env file, each on its own line. If you append them with
`echo >>`, first check that the file ends with a newline: otherwise the new variable joins the
previous line and becomes part of its value.

```sh
SKYHOLD_ADMIN_PASSWORD='a long initial password'
SKYHOLD_ADMIN_TLS_DIR=/home/<you>/.config/skyhold/admin-tls
```

Start the hub with `set -a; . ~/.config/skyhold/dev.env; set +a; pnpm dev` from a fresh shell
(variables are read only at start-up, so restart the hub after changing them). Then open
`https://localhost:8443`, accept the certificate warning, sign in as `admin` with the initial
password, and choose a new password.

To check a running hub without printing secrets, list the variable names it was started with.
Read them from `node start.mjs`, which passes its environment to Electron: Electron overwrites
the memory that its own `/proc/<pid>/environ` shows, so that lists nothing.

```sh
tr '\0' '\n' < /proc/$(pgrep -nf 'node start.mjs')/environ | grep -oE '^(SKYHOLD|IMMICH|HA|MEALIE|MA|ABS|JELLYFIN)_[A-Z_]*'
ss -ltn | grep 8443
```

Variables are read only when the hub starts. After changing the dev env file, restart the hub;
**Try again** on a plugin restarts it with the values the hub already has.

The shell log says which state the remote is in: "Admin remote listening", "Admin remote is
off" with reason `no-password` or `disabled`, or "Admin remote certificate could not be read".
The panel shows the same under the buried **Settings › System › Advanced** page, never in the health
checklist.

Under WSL with VS Code, the Ports view auto-forwards only some ports. The admin server runs in an
Electron utility process that VS Code may not detect. If `https://localhost:8443` does not
answer from Windows while `ss` shows the port listening, add port 8443 in the Ports view.

To skip TLS instead, set `"admin": { "tls": "off" }` in `config.jsonc` and open
`http://localhost:8443` (the GUI then warns that passwords cross the network unencrypted).
`SKYHOLD_RESET_ADMIN=1` returns the account to the first sign-in, at every start while it is
set. The `set -a` line above exports it into the terminal, and removing it from the dev env file
afterwards does not unexport it. Run `unset SKYHOLD_RESET_ADMIN`, or start from a fresh shell.
The shell logs "Admin password reset from the host" each time it resets. For GUI work,
`pnpm --filter @skyhold/admin dev` serves the GUI with hot reload on port 5174 and forwards
`/api` to the running hub (`SKYHOLD_ADMIN_DEV_TARGET`, default `https://localhost:8443`).

No sound under WSL usually means `libpulse0` is missing: WSLg provides a PulseAudio server, but
Chromium uses it only when libpulse is installed and otherwise falls back to ALSA, which has no
output device there. The shell warns at start-up when this is the case.

Under WSLg the mouse reaches Electron as two devices: presses as a `mouse` pointer and movements
as a separate `pen` pointer. The renderer mends this before any handler sees it
([`pointerQuirks.ts`](../apps/ui/src/layout/pointerQuirks.ts)), so drawing and dragging work with
a mouse. `SKYHOLD_DEBUG=1` logs the pointer events the page receives, for input that behaves
differently on another machine.

Other development variables for the shell:

| Variable                                                | Effect                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `SKYHOLD_KIOSK=1`                                       | Run as the kiosk does (same as `--kiosk`)                                                  |
| `SKYHOLD_SETUP=1`                                       | Offer first-time setup in a window                                                         |
| `SKYHOLD_FAIL=clock,recipes`                            | Make those widgets fail, to check fail-soft behaviour                                      |
| `SKYHOLD_PLACEHOLDERS=1`                                | Show widgets as placeholders, for layout work                                              |
| `SKYHOLD_SCREENSHOT=<file.png>`                         | Save the UI as a PNG after start-up, then quit                                             |
| `SKYHOLD_SCREENSHOT_DELAY`, `SKYHOLD_SCREENSHOT_SCRIPT` | Wait this many ms first (default 1500); run this JavaScript in the page before the capture |
| `SKYHOLD_RELEASE_KEY=<file>`                            | The release public key updates are verified with, in place of the packaged one             |

Messages such as `Failed to connect to the bus` at start-up are harmless on WSL and minimal
installs: there is no D-Bus system bus, which Electron uses only for desktop integration (power
and keyring hints). `Could not dlopen libGL.so.1` means Mesa's GL libraries are missing
(`libgl1`, `libegl1`); Chromium then renders in software, which works but is slower.

If Electron starts as plain Node.js (errors such as "does not provide an export named"), the
environment has `ELECTRON_RUN_AS_NODE` set, as editor extension processes do. `pnpm dev` and
`pnpm --filter @skyhold/shell start` clear it; clear it yourself when running Electron directly.

### Windows development

Windows is supported for development only, never for production.

**WSL2 (recommended on Windows).** Windows 11 with WSL2 and Debian 13 is an optional environment
for core and UI development. Clone the repository inside the WSL filesystem, not a mounted Windows
drive, when using Linux tooling. Install the same Node.js and pnpm versions as the Linux
reference, and the Electron runtime libraries above; WSLg then shows the windowed shell.

**Native Windows.** Windows 11 can also be used for core and UI work with the windowed shell and
the `dev-stub` platform adapter. Linux-only parts (the `skyhold-system` helper, the
`linux-kiosk` adapter, sway kiosk session and packaging) cannot be built or run there. Repository scripts and
tests must not rely on Windows-only behaviour, so they stay runnable on the Linux reference.

Do not treat either Windows setup as a substitute for testing the Linux kiosk: touchscreen
devices, the sway kiosk session, systemd startup, power control, GPU acceleration and appliance packaging require
native Linux validation.

## Production setup

Select a supported stable Electron release whose bundled Chromium is version 144 or newer, as
required by the canonical design. Electron bundles its own Node.js runtime; the development
Node.js version above is for tooling and is not a production system dependency.

### Raspberry Pi 5

1. Install the current 64-bit Raspberry Pi OS Lite image. Do not install a desktop environment.
2. Configure the appliance user, hostname and network during imaging or first boot.
3. Boot the Pi, update the OS, and record the image release and Debian base in qualification
   results.
4. Install the packaged Skyhold application and its declared runtime dependencies.
5. Enable the systemd unit that starts sway and launches the Electron shell in kiosk mode.
6. Verify touch input, audio, hardware-accelerated rendering, wake/sleep and camera playback on
   the actual display and Pi.

### x86 appliance

1. Install Debian 13 amd64 using a minimal profile without a desktop environment.
2. Configure the appliance user, hostname and network; apply current security updates.
3. Install the packaged Skyhold application and its declared runtime dependencies.
4. Enable the systemd unit that starts sway and launches the Electron shell in kiosk mode.
5. Verify the same kiosk, input, audio, rendering and integration behaviours as on the Pi.

### Your own timer sounds

Put MP3 files in the `sounds` folder of the hub's data directory: on an appliance,
`/var/lib/skyhold/data/sounds` (in development, `sounds` in Electron's user data directory).
The kiosk user `skyhold` must be able to read them:

```bash
sudo install -o skyhold -g skyhold -m 644 "Rising chime.mp3" /var/lib/skyhold/data/sounds/
```

The hub notices new, renamed and removed files by itself. Each file is offered under
**Settings › General › Timer sound** by its name without `.mp3`, so name it as you want it shown.
A renamed or removed file that was chosen falls back to the default tone until another is chosen.
The folder is not in backups: keep your own copy of the files.

## Runtime and external dependencies

- Production runs the packaged Electron application; a system-wide Node.js installation is not
  required unless the packaging design later demonstrates otherwise.
- The production host needs sway, systemd, the Electron Linux runtime libraries, Wayland support,
  GPU drivers and audio runtime libraries. The concrete package list must be generated and tested
  for both Debian 13 architectures before publishing an installer.
- Electron `safeStorage` may depend on an available desktop secret service. Raspberry Pi OS Lite
  may not provide one; see the [credential storage open question](skyhold.md#15-open-questions).

The core must start and keep running without any of the following; each enables a feature.

- MQTT integration requires an external MQTT 5 broker; Home Assistant's Mosquitto is the default
  setup target. See the [MQTT topology decision](skyhold.md#6-mqtt-interface) for v1 scope and
  future options.
- The Home Assistant plugin requires a configured Home Assistant instance.
- The Excalidraw web plugin (vx) requires a separately hosted, local Excalidraw server. The Draw
  app needs no service.
- The Mealie, Music Assistant, Immich, Jellyfin (vx) and Audiobookshelf plugins each require their own
  service. Audiobookshelf must be 2.37.1 or later.
- The Seneschal plugin (voice, in any release) requires a Seneschal server, which works beside Home Assistant.
- The hub as a voice satellite needs a USB microphone, Home Assistant, and access to GitHub and the Python package index
  while it installs. It installs a few packages of Debian too.

## Qualification and maintenance

This environment spec does not claim that every target has already been tested. Record OS image
release, architecture, hardware, dependencies and results when running hardware qualification.
Update [environment.yml](environment.yml) and this guide together when supported versions or
requirements change.

Before creating or publishing installers, verify the exact Electron shared-library dependencies
and package names on Debian 13 arm64 and amd64. Keep development-only tools out of production
images. Recheck OS support and Node.js LTS status when upgrading the baseline.

## References

- [Debian 13 release information](https://www.debian.org/releases/stable/)
- [Node.js release schedule](https://nodejs.org/en/about/previous-releases)
- [Electron installation and binary documentation](https://www.electronjs.org/docs/latest/tutorial/installation)
- [Electron stable releases and bundled Chromium versions](https://releases.electronjs.org/releases/stable)
