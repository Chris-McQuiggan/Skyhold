# Admin Remote

The design of the admin remote. Decisions are recorded in [ADR-031](../adr/ADR-031-admin-remote.md);
changing its scope or security behaviour needs the maintainer's approval.

## Purpose

The admin remote lets the household's administrator manage the hub from a laptop or phone
browser on the home network, without SSH or editing files. It is a management console and a
deliberate back door to settings. It is not a remote control: it never opens widgets, plays media
or draws. Nothing else, including the panel, MQTT, plugins and voice, can reach what it does.

## Requirements

| ID  | Requirement                                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Reachable from anywhere on the LAN, or only from configured CIDR ranges                                                                                               |
| R2  | The configuration names the username. There is no default password: the administrator sets the initial one in the env file, or the remote stays off                   |
| R3  | The administrator must change the password on first sign-in                                                                                                           |
| R4  | A basic graphical interface in the browser                                                                                                                            |
| R5  | The administrator can change anything in the configuration, including service URLs and API keys                                                                       |
| R6  | Once releases exist, the administrator can see whether a newer version exists and install it                                                                          |
| R7  | The administrator can read logs and service health                                                                                                                    |
| R8  | The administrator can reset or change the settings PIN                                                                                                                |
| R9  | Password managers can save and fill the username and password (targets: Apple Passwords, Bitwarden, Google Password Manager in Chrome, Proton Pass, Vaultwarden, etc) |
| R10 | HTTPS by default, but an external reverse proxy (such as Nginx Proxy Manager) can terminate TLS instead                                                               |
| R11 | Admin information on the panel is buried deep in settings, so it never distracts everyday users                                                                       |

Also in scope: test connection, a diagnostics bundle, backup download and restore, restart and
reboot, a sessions list, an optional `/healthz`, an MQTT allowlist editor and storage housekeeping.
The panel cannot change anything about the remote, `"local"` covers every interface's subnet, and
the GUI is en-GB only. [Future work](#future-work-vx) lists what is out of scope.

## Architecture

```text
 Browser (laptop/phone)        optional reverse proxy                 Hub
 ───────────────────────   ───────────────────────────   ┌──────────────────────────────────────┐
 Admin GUI (Vue SPA)  ◄──►  TLS termination (NPM etc.) ◄─►│ admin server (utility process)       │
   fetch /api/…                                           │  TLS, address checks, cookies,       │
   EventSource /api/events                                │  static files, rate limits           │
                                                          └──────────────┬───────────────────────┘
                                                                         │ dedicated MessagePort,
                                                                         │ admin protocol
                                                          ┌──────────────▼───────────────────────┐
                                                          │ admin host (shell main process)       │
                                                          │  sign-in, sessions, audit,            │
                                                          │  one dispatcher for admin operations  │
                                                          └──────┬─────────────────────┬─────────┘
                                         direct service calls    │                     │ Unix socket
                                                          ┌──────▼────────┐    ┌───────▼─────────┐
                                                          │ core services │    │ skyhold-system│
                                                          │ and config    │    │ (root helper)   │
                                                          └───────────────┘    └─────────────────┘
```

- **The admin server** runs in its own Electron utility process, supervised like a plugin host
  (design 5.4, ADR-012). If it crashes or cannot bind its port, it restarts with backoff and then
  reports `down`. That status appears only in the admin GUI and the buried panel page, never in
  everyday views. The panel keeps running (design 9). The server uses only Node.js built-ins
  (`node:https`, `node:http`, `node:crypto`, `node:net`), holds no state, and never sees the
  password hash.
- **The admin host** lives in the shell main process. It owns sign-in, sessions, the audit log and
  a single dispatcher listing every admin operation. Each operation calls the API of the service
  that owns the data. Because those are the same services that the panel's commands use, state
  stays authoritative in the core, and the panel shows the result of an admin change at once.
- **The GUI** is a separate Vite entry, `apps/admin`. It uses Vue, `packages/ui-kit` tokens and
  `vue-i18n`, so it adds no dependency. It is laid out for a desktop or phone browser, not for the
  panel's reach zones. It loads nothing from outside the hub.
- **Root work** (installing an update, rebooting, reading the journal) goes through the existing
  `skyhold-system` helper, with one allowlisted operation each.

### Why admin operations are not commands

The design makes every action a command so that one registry and one exposure table decide which
channel may do what. Admin operations are different: no channel other than the admin remote
should ever reach them. Keeping them out of the registry means:

- no exposure-table entry, mistaken grant or plugin command request can route an admin operation
  to MQTT, a plugin or voice, because the registry does not contain them;
- the panel's bridge session cannot reach them, so knowing the settings PIN gives no admin power;
- the admin surface is one file, the dispatcher, that can be reviewed and tested on its own.

The cost is that admin operations skip the registry's guards. Each operation therefore validates
its own arguments against a JSON Schema, checks re-auth where marked, and writes an audit record.
Where the panel has a matching command (`plugin.restart`, `system.update`), both call the same
service method, so the behaviour cannot drift. A plugin restart starts the instance with the
settings and keys saved since it started, if they changed.

## Turning it on (R1, R2)

The remote has no default password, so it is off until the administrator sets one:

1. Add the initial password to `/etc/skyhold/secrets.env` (root-only, ADR-028) as
   `SKYHOLD_ADMIN_PASSWORD`, or under the variable named by `admin.initialPasswordFromEnv`.
2. Restart Skyhold (`systemctl restart skyhold-kiosk`), because systemd reads the file only
   at start.
3. Open `https://<hub>:8443` and sign in as `admin` (or `admin.username`) with that password.

Without the variable, and before any password has been set, the server does not listen at all.
The buried panel page says "Off: no initial password in secrets.env". With `admin.enabled` set to
`false`, it stays off even when a password exists.

After the first password change the variable is ignored. The admin GUI's Overview then
recommends removing it from `secrets.env`.

## Network access (R1)

- The server listens on all interfaces on `admin.port` (default `8443`).
- On every connection it checks the peer's address (`socket.remoteAddress`, with IPv4-mapped IPv6
  addresses converted to IPv4). It closes the connection before TLS completes if the address is
  not allowed.
- `admin.allowFrom` takes CIDR ranges, the keyword `"local"`, or both:
  - `"local"` (the default) means the subnets of every network interface on the host, including
    a second interface on another VLAN, plus loopback. Container bridges are left out. The list
    is recomputed when an address changes. This is "the LAN" without guessing. It does not cover
    other private ranges such as VPN networks.
  - CIDR ranges, for example `["192.168.10.0/24", "fd12:3456::/64"]`, narrow or widen access. A
    range outside private address space (RFC 1918, RFC 4193 unique local, link-local, loopback) is
    refused at load time unless `admin.allowPublic` is `true`. The admin GUI then shows a standing
    warning.
- With a [reverse proxy](#behind-a-reverse-proxy-r10), the proxy's address is checked instead, and
  `allowFrom` applies to the client address that the proxy reports.
- The host firewall ([nftables.conf](../../apps/shell/deploy/host/nftables.conf)) gets a rule
  like the SSH rule: the admin port is accepted only from the LAN sets. The application check is
  the authority. The firewall rule is defence in depth.
- A change to `allowFrom` or `proxy` that would exclude the browser making it is refused, so the
  administrator cannot lock themselves out.

## Transport security (R10)

The password and API keys cross the network, so the default is HTTPS.

- **Self-signed certificate (default, `admin.tls: "self-signed"`).** On installation, the
  package's maintainer script creates a certificate and key with `openssl` (added to the
  package's `Depends`) in `/etc/skyhold/admin-tls/`. The key is owned by root, group
  `skyhold`, mode 0640. The certificate names the host name, `<hostname>.local` and the host's
  addresses at install time. The script never replaces existing files. The SHA-256 fingerprint is
  shown on the buried panel page and in the admin GUI, so the administrator can check the browser
  warning once.
- **Own certificate.** `admin.tls: { "certFile": …, "keyFile": … }`, for example from the
  household's own CA.
- **Off.** `admin.tls: "off"` serves plain HTTP. Without a proxy, the admin GUI shows a standing
  banner that passwords and keys cross the network unencrypted. This follows the
  acknowledged-plaintext approach in ADR-014.
- **Headers on every response:** a Content Security Policy of
  `default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, plus
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and
  `Cache-Control: no-store` on `/api/`.

### Behind a reverse proxy (R10)

A proxy such as Nginx Proxy Manager, Caddy or Traefik can terminate TLS with a trusted
certificate, for example a Let's Encrypt certificate obtained through a DNS challenge. This also
avoids certificate warnings, which helps password managers (R9).

```jsonc
"admin": {
	"tls": "self-signed", // or "off"; see below
	"proxy": {
		"trusted": ["192.168.1.20"], // the proxy's address(es)
		"publicOrigin": "https://hub.home.example", // the URL browsers use
		"only": true, // default: refuse direct connections
	},
}
```

- Only connections from `proxy.trusted` addresses may send forwarding headers. From them, the
  server takes the client address from `X-Forwarded-For` (the rightmost entry, which the proxy
  added) and checks it against `allowFrom`. It uses that address for rate limits and the audit
  log. Forwarding headers from any other address are ignored.
- The proxy must send `X-Forwarded-Proto: https`. A request without it is refused, because the
  session cookie is `Secure` and the browser must be on HTTPS.
- `Origin` checks and redirects use `proxy.publicOrigin`, not the `Host` header.
- With `proxy.only: true` (the default when `proxy` is set), only the proxy can connect.
- **The proxy-to-hub hop.** The proxy can connect to the hub over HTTPS (leave `tls` as
  `"self-signed"` and set the proxy's upstream scheme to `https`). Then nothing crosses the LAN in
  plain text. With `tls: "off"`, that hop is plain HTTP on the LAN. The admin GUI then shows a
  note rather than the standing banner, because the browser's own connection is encrypted.
- **Server-Sent Events.** The server sends `X-Accel-Buffering: no` (nginx then passes events
  through unbuffered) and a comment every 25 seconds, so proxy idle timeouts do not close the
  stream.

## Account and sign-in (R2, R3)

There is one administrator account. Skyhold has no profiles (design 5.2), and the account is
separate from the settings PIN.

- The username is `admin.username` in `config.jsonc` (default `admin`). It can be changed from the
  Security page.
- The initial password comes only from the environment ([Turning it on](#turning-it-on-r1-r2)).
  `config.jsonc` never holds secrets (ADR-028).

### First sign-in

1. The administrator signs in with the initial password.
2. The session is marked `mustChangePassword`. Until the password changes, the server answers
   every request except `POST /api/password` and `POST /api/logout` with status 403 and the
   error `password-change-required`, and the GUI shows only the change-password page.
3. The new password must have at least 12 characters and at most 256, and must differ from the
   initial password and the username. There are no composition rules (NIST SP 800-63B). It is
   normalised to Unicode NFC before hashing.
4. After the change, every other session is signed out.

### Storage and checks

- Only a salted PBKDF2-SHA-256 hash is stored, with 600 000 iterations, using WebCrypto like the
  PIN. It is kept in a versioned `admin` document in the database (ADR-009). The hash is never
  logged or exported. A backup includes it only inside the passphrase-encrypted part (ADR-014).
- Comparisons are constant-time.
- **Backoff:** after 5 failed sign-ins from one address, each further try from that address waits
  30 seconds, doubling up to 15 minutes. After 20 failures in an hour from any address, all
  sign-ins wait. Each failure goes in the log and the audit log with the source address and
  username, never the password.

### Sessions

- A session is a random 256-bit id in a cookie: `__Host-fh_admin`, `HttpOnly`, `Secure`,
  `SameSite=Strict`, `Path=/`. Sessions are held in memory, so restarting the hub signs everyone out,
  except the restart an install or rollback makes: the hub stores a hash of each token just before
  it, and the next start uses them once, within 30 minutes, without the re-auth window
  ([ADR-045](../adr/ADR-045-updates-when-asked.md)).
  With `tls: "off"` and no proxy, the cookie is named `fh_admin` and is not `Secure`, because
  browsers refuse `__Host-` cookies over HTTP.
- A session expires after 30 minutes without a request (`admin.sessionIdleMinutes`) and always
  after 12 hours.
- **Cross-site requests.** Every request that changes something must have an `Origin` header
  matching the server's origin (or `proxy.publicOrigin`), and the custom header
  `X-Skyhold-Admin: 1`. A form on another site cannot send that header.
- **Re-auth.** Operations marked "re-auth" need the password entered within the last 5 minutes,
  even in a valid session.
- The Security page lists active sessions (sign-in time, last request, address, browser) and can
  sign out one or all of them.

### A forgotten admin password

The reset needs root, so it cannot be used by someone who only has the panel or the LAN:

1. Put a new initial password in `secrets.env`.
2. Start Skyhold once with `SKYHOLD_RESET_ADMIN=1`, as for the PIN (for example with a
   systemd drop-in, or by adding it to `secrets.env` and removing it after).
3. The stored hash is deleted, and the account returns to the first-sign-in state.

It cannot be reset from the panel, over MQTT, from a plugin or from the remote itself.

## Password managers (R9)

Password managers find logins by recognising standard form fields, and match a saved login to the
page's origin (scheme, host and port). The GUI follows the
[HTML autofill rules](https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#autofill)
and the conventions the targets rely on:

- **Sign-in page** (`/login`, a real URL, not only an in-app view): a `<form method="post">` with
  a labelled `<input name="username" autocomplete="username">`, a labelled
  `<input type="password" name="password" autocomplete="current-password">` and a submit button.
  A script sends it with `fetch`. After success it loads `/` as a full page navigation, which is
  how managers detect a successful sign-in and offer to save.
- **Change-password page** (`/account/password`): a username field with `autocomplete="username"`
  holding the current username (read-only), the current password with
  `autocomplete="current-password"`, and the new password and its confirmation with
  `autocomplete="new-password"`, `minlength="12"` and `maxlength="256"`. Managers then offer to
  generate a strong password and update the saved login. The same page serves the forced first
  change.
- **`/.well-known/change-password`** redirects to `/account/password`
  ([W3C](https://w3c.github.io/webappsec-change-password-url/)), so a manager's "change password"
  action lands on the right page.
- **Re-auth dialog**: a form with the read-only username and a `current-password` field, so the
  manager fills it.
- Never `autocomplete="off"`, never blocked pasting, and the fields are not split across steps.
- **Keep one URL.** A login saved for `https://skyhold.local:8443` does not match
  `https://192.168.1.50:8443` or the proxy's `https://hub.home.example`. Use one address, or add
  the others to the saved login.
- **Certificate warnings.** Some browsers' built-in password managers do not save or fill
  passwords on a page with a certificate error. Trusting the hub's certificate on the device, or
  using a proxy with a trusted certificate, avoids this.

## Panel visibility (R11)

The panel stays a family device, and it cannot change anything about the admin remote. Admin
information appears in one place only: **Settings › System › Advanced › Admin remote**, the last
item on a collapsed Advanced section. The page is read-only and shows:

- the state: on, off (and why: no initial password, disabled, port unavailable) or failing;
- the address to open, and the certificate fingerprint.

Turning the remote on or off, and every other admin setting, is done only through
`config.jsonc`, `secrets.env` or the remote itself.

The panel never shows admin notices, lockouts or warnings in toasts, the dock or the health
checklist. Those appear in the admin GUI only. An admin change to settings, the PIN or a plugin
simply takes effect on the panel.

## The GUI (R4)

A single-page application with a navigation list. Every page works at phone width. On pages that
edit (Configuration, Apps), each section folds away; a section with changes that are not saved is
marked even when folded, a bar at the bottom names them with Save and Discard, and the console
asks before leaving the page or closing the tab while anything is unsaved. v1 ships in
en-GB only, but every string still goes through `vue-i18n`, so other locales can be added later.
Dates use Temporal and `Intl` in the hub's time zone. Every page, sign-in included, ends with the
AGPL source notice: a **Source code** link to `repository.url` in the root `package.json`, the
running version and the licence. A fork changes that field so the link points at its own code.

| Page            | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview        | Version, uptime, overall health, plugins needing attention, update available, security notes (plaintext store, HTTP, public ranges, initial password still in `secrets.env`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Health          | [Health](#health) per area, with Retry and Restart. Configured instances that are not running are listed as turned off or not started, with what to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Logs            | Live log, earlier boots, filters, download                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Configuration   | Host settings, MQTT and its allowlist, plugin instances, display settings, sound (output, cast cap, boost, limiter, remote resume), configuration history. Each instance's card folds into **Connection and keys** (what the service adds, its URL or each connection's URL and key, its other keys with their source, never their values, Test connection, sign-in and clearing a web app's site data), **Settings**, **Edit as JSON**, **Network and permissions** and **Memory**, all saved by the page's one Save                                                                                                                                                                                                                                                                                                                   |
| Hub credentials | The credential store's state, and secrets that belong to no plugin instance: the hub's own (MQTT, an update source's keys) and any left by a removed instance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Apps            | Configured widgets: add, rename, change icon, choose sources in order of preference, remove (a type's own app is kept as hidden) and add back (ADR-029). Says when a capability has no usable source, and why (nothing provides it, only restricted instances do, none working, an instance turned off)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| App order       | The order of the panel's Apps menu (`appOrder`, through `settings.update`): drag or move with buttons, and **Default order**. The panel changes it too (Settings › Dock › Rearrange apps); the last save wins.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Layout          | The default ambient (glance) layout that the panel's **Reset to default** puts back: **Use the current layout** copies the panel's saved layout with its band sizes, **Reset to the packaged layout** goes back to the shipped one. A preview of both; neither changes what the panel shows ([ADR-024](../adr/ADR-024-configurable-ambient-layout.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Panel           | The household settings, through `settings.update`, all but one of which the panel also has in its own Settings: the mounting height (or the defaults for the display's shape), reach zones from it or set by hand with where each falls on the canvas and above the floor, the dock's pinned apps and Show apps that are not set up, timer quick-start times and sound (a shipped tone or a file in the sounds folder), skip lengths, and, only here, where timers are kept: Automatic, this hub or a provider's list, with where they are now and why ([ADR-049](../adr/ADR-049-one-timer-source.md)). One Save sends only what changed; the core checks the zones as for the panel, and where a layout fits only with scrolling the page offers to turn it on (`layouts.fitZones`) and save. The last save wins, here or on the panel |
| Wi-Fi           | The guest Wi-Fi network the panel shows as a QR code (design 7.4): name, security and whether it is hidden, saved to `config.jsonc` (`wifi`), and the password, saved to the credential store (`hub:wifi` / `password`) and never shown here.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Kiosk           | The host's display and session settings in `kiosk.env`: GPU, output, rotation, mode, scale, touch offset, maintenance key, sway debug log and notice. Choices come from the hardware. Each save is tested and comes back by itself unless kept ([ADR-032](../adr/ADR-032-system-helper.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Voice satellite | Makes the hub a voice satellite of Home Assistant ([ADR-048](../adr/ADR-048-voice-satellite-on-the-hub.md)): install it under a name, see whether Home Assistant is connected, show the key that Home Assistant asks for, choose the microphone, echo cancellation and the volume, check for a newer release and install it, and remove it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Updates         | Installed and available versions, release notes, install and roll back. The operating system's own updates, read only: whether unattended-upgrades installs security updates by itself, when it last ran without errors and whether its last run since boot failed, the updates waiting (from a simulated `apt-get dist-upgrade`, security ones counted), and whether a reboot is needed (`/run/reboot-required`, or a kernel image changed since boot), with **Reboot** beside it. Installing other OS updates is done on the host                                                                                                                                                                                                                                                                                                     |
| Security        | Account, sessions, allowed ranges and proxy, TLS fingerprint, settings PIN, audit log                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| System          | Restart Skyhold, reboot the host, backup download and restore, diagnostics download, storage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Configuration (R5)

### What can be changed

Everything in `config.jsonc` ([config.example.jsonc](../../apps/shell/deploy/config.example.jsonc)),
plus the display settings that the panel edits (`settings.core`), without the settings PIN, and
the hub's audio pipeline (design 4.5), which only the admin remote changes: the sound output
(`audio.select`, applied at once) and how media is levelled (`audioProcessing`: the maximum cast
volume, the boost and the limiter), and **Remote resume** (`remoteResumeMin`: how long paused
media still takes play and pause from MQTT, ADR-021), **Show what was heard and said by voice**
(`assistantWords`, on by default; ADR-047), what music and video do while the voice assistant listens or speaks
(`assistantMedia`: turned down, or muted; ADR-048), and the **Special theme** (`specialTheme`: a
look, its first and last day, whether its decorations show, and whether it overrides the yearly themes) and the **Special themes every year** (`specialThemeYearly`: a look, its occasion, the days before and after, and its decorations; design 8). The panel keeps the volumes: Master, Media, Alarms and
Notifications ([ADR-036](../adr/ADR-036-sound-categories.md)). That includes:

- `instanceId`, the MQTT broker URL and username, and the MQTT **base topic** and Home Assistant
  **discovery prefix**. A save that changes these reconnects, and first
  clears the retained messages it leaves on the old topics, so no stale hub or device remains. It
  cannot clear them while the broker is unreachable;
- the **MQTT allowlist** for alarm and interrupt senders (`alarmAllowlist`,
  `allowUnidentifiedAlarms`). It is ordinary configuration, but it gets its own form with an
  explanation, because a wrong entry lets another client raise interrupts;
- plugin instances: add, remove, enable, disable, their settings, URLs and grants. The plugins
  offered for a new instance are the ones the build bundles (`config.read` returns them). A new
  instance's settings start as its plugin's defaults (`config.read` returns `defaults`, from the
  `skyhold.defaultSettings` block of each plugin's `package.json`). This happens only when the
  instance is added; existing instances are never changed. The grants a plugin asks for are listed in plain
  words with their ids, and **Allow all of these** ticks them together when there are more than two. For a
  voice assistant the page also says that whoever it hears can use them, and warns while none is ticked;
- each instance's **Sound level** (`level`, 25 to 200 %, default 100,
  [ADR-036](../adr/ADR-036-sound-categories.md)), offered for plugins whose instances play on the
  hub (`config.read` returns them as `plays`): media they serve, casts or web widgets. It evens
  out sources at the same Media volume and never shows on the panel. The instance page says when
  the shell's volume bridge could not fully apply it to a web widget (`soundControl`: the page's
  own volume is set instead, or the page plays muted);
- **experimental features** (`experimental`, off by default): a plugin whose `package.json` marks
  it `skyhold.experimental` (Jellyfin) is started by the hub and shown here only while
  this is on. While it is off, the plugin is not offered for a new instance, and its existing
  instances keep their place in the file but are left out of the forms, sign-in, site data and
  the plugin list; only the raw text shows them. A save that turns it on
  or off starts or stops those instances at once;
- the `admin` section itself, with the lock-out guard;
- **display power** (`displayPower`, [design 4.7](../skyhold.md#47-presence-and-display-power)):
  when the panel dims and turns off, whether presence, touch or both count as activity, and how
  long touches are ignored after the display turns on (`wakeGuardSeconds`). Only
  the administrator sets these; the panel's settings do not show them. A save applies them at
  once;
- **notification timeouts** (`notifications.timeouts`,
  [ADR-038](../adr/ADR-038-notification-timeouts-and-center.md)): how long info, notice, alarm
  and interrupt notifications show before they time out into the panel's notification center.
  Each is its default (5 seconds, 5, 10 and 10 minutes), a number with a unit chosen from
  seconds, minutes and hours (saved as `"30s"`, `"10m"` or `"2h"`) up to 24 hours, or never. Any order is accepted and used as set. Only the administrator sets these. A save applies them at once to notifications raised after it;
- **alarms and the notification center** (`notifications.alarms`, `notifications.center`,
  [ADR-044](../adr/ADR-044-alarm-ringing-and-center-contents.md)): how long an alarm rings
  (`ringFor`, until dismissed by default), how long it is quiet before it rings again
  (`ringAgainAfter`, 5 minutes by default, or never), and whether the center keeps interrupts such
  as the doorbell (`interrupts`, on by default). A save applies at once, to an alarm already
  ringing too;
- **apps**: the configured widgets the panel's dock and Apps show, with their names, icons and
  sources ([ADR-029](../adr/ADR-029-configured-widgets-and-source-mapping.md)).
  They are core settings (`settings.core.widgets`), not `config.jsonc`, and are set up
  only here; which apps are in the dock stays on the panel. The order of the Apps menu
  (`settings.core.appOrder`) is set here or on the panel. Commute is also listed, as a
  glance-only app with sources and items for each page
  ([ADR-031](../adr/ADR-031-admin-remote.md)).

The GUI builds its forms from the configuration's JSON Schema and each plugin's settings schema
(design 5.1). It also has a raw JSONC editor validated against the same schema.

### Saving the file

- **Validation first.** A change is checked against the schemas. An invalid change is refused
  with the field and reason, and nothing is written.
- **Conflicts.** The GUI sends the revision (a SHA-256 hash of the file) it edited. If the file
  changed on disk since then, the save is refused and the GUI offers to reload.
- **Atomic write.** The hub writes a temporary file in the same directory, flushes it to disk and
  renames it over `config.jsonc`, keeping mode 0600. It keeps the last 5 versions as
  `config.jsonc.<timestamp>.bak`. The configuration history lists them and can restore one.
- **Comments.** The hub cannot keep hand-written comments without a JSONC editing library, which
  would be a new dependency. When the admin remote first saves, the old file is kept as a backup.
  The new file starts with a comment saying the hub manages it. Hand edits still work; their
  values are kept, but not their comments. Keeping comments is [future work](#future-work-vx).
- **Secrets are refused.** A value that looks like a secret is never used: the plugin instance
  holding it does not start ([ADR-042](../adr/ADR-042-partial-host-config.md)). The remote therefore refuses to save one into `config.jsonc`; keys go in each
  instance's **Connection and keys**, which sends them beside the configuration, never into it.
- **Keys with the configuration.** `config.update` may carry `credentials`: per instance, each
  key's new value, or `null` to clear it. The hub checks the configuration, writes the file, then
  stores the keys under the instance's scope, so a refused or conflicting save stores none. Each
  instance whose keys changed then restarts with them, even if its entry in the file did not. A
  key for an instance the saved file will not have is refused. Any key change needs re-auth, as
  `credentials.set` does; values are never returned, logged or audited (the audit names the key).
  A new instance's URL and keys can be entered and tested before it is first saved, and are saved
  with it; signing in needs it saved, because the hub keeps the token it receives.
- **Applying.** Each field's schema says whether it applies live, restarts a plugin instance, or
  needs a restart of Skyhold. The GUI says which before saving and offers **Restart now**.

### Test connection

Before saving a service URL or credential, **Test connection** asks the plugin to make one
read-only request with the unsaved values, for example Home Assistant's `GET /api/`. It reports
success, an authentication failure, a certificate error, or an unreachable host. It reuses each
plugin's health probe through a new SDK request, `probe`, which runs in a short-lived instance
that never joins the running hub. Nothing is saved, and the running instance is not touched. A plugin may
add a message to a success, which the page shows: Seneschal's says in which room it has the panel.

`probe` is optional in the plugin SDK. A plugin without it shows "Test connection is not
available for this plugin". Each plugin document has a short section saying what its probe
requests, as the [plugin template](../templates/plugins.md) asks.

### Service URLs

A URL may come from the file (`settings.url`) or from an environment variable (`settingsFromEnv`).
If both are set, the environment variable wins. Each instance's URL is in its
card's **Connection and keys** on the Configuration page, with its keys and tokens and **Test
connection** ([ADR-031](../adr/ADR-031-admin-remote.md)); typing one there moves it into the file.
Testing an instance not saved yet names its plugin and uses only the keys typed, never any left in
the store under that id.

A plugin whose service has several products, each with a key and a URL of its own, declares
`connections` in its manifest
([ADR-031](../adr/ADR-031-admin-remote.md)).
Its card then shows one row per connection, with the URL beside its key and a warning when one is
set without the other. **Save URLs** saves them all. Each row has its own **Test**, which sends only
that connection's URL and key, as typed, and shows its result on the row. The hub refuses, before saving or testing, a
connection URL whose origin is not the declared one.

A plugin whose service gives a **pairing code** (SDK minor version 8) declares `pairing` in its manifest: what
such a code starts with, and which of its parts are settings and which the key. The card then has a field for the
code. A pasted code is taken apart in the browser at once: its parts fill the URL, the other settings and the
key, and the field is emptied, because the code holds the key. One that belongs to another service, or that has
a part missing, changes nothing, and the field says so.

A plugin may also answer `lookup` (SDK minor version 5): choices for a settings form, such as
stations matching a name, through `plugins.lookup`
([ADR-031](../adr/ADR-031-admin-remote.md)).
The Configuration page shows a plugin's settings as a form, with the JSON under **Edit as JSON**
([ADR-035](../adr/ADR-035-plugin-manifest.md)). There the choices are searched as someone types, as UK Transit's
stations are in a form of its own, or listed by name, as the people are whose apps Seneschal tells apart. The panel's
own apps can be listed in the same way. A list is loaded when the first setting needs it. When there is nothing to
choose from, the form says why and has a button to load it again. The lookup uses the saved URL and key, so an instance
has to be saved first.
The card shows where the URL comes from, and its value: URLs are not secrets, so
`config.read` returns the value of each variable mapped to `url` (`envUrls`), and no other
variable's. For a value from the environment it offers **Set it here instead**, which removes the
mapping and writes the URL into `config.jsonc`.

### API keys and tokens

Secrets are **write-only**. The GUI can set, replace or clear them, but never shows a stored
value. It shows "set" or "not set", where the value comes from, and when it last changed.

- **Store (ADR-014).** Setting a credential writes to the encrypted credential store, which
  wins over an environment variable (ADR-028). The instance then restarts with the new value.
- **`secrets.env` (ADR-028).** The hub never writes this root-only file. A value supplied only
  there is shown as "from secrets.env". The administrator can override it in the store, or edit
  the file over SSH.
- **No store yet, or a plaintext store.** Before the store exists, keys cannot be changed
  remotely, and the page says so. If the store is in acknowledged plaintext mode (ADR-014), the
  page shows that warning, and the acknowledgement can be given here.
- **Adding a key.** Each connection card has **Add a key**, which writes to the store under that
  instance. Its name is chosen from a list of the names the plugin reads that the instance does
  not have yet, or typed after choosing **Another name**. Nothing is chosen in advance.
  `credentials.status` returns `names`, from the `skyhold.credentials` block of each plugin's
  `package.json`, and `about`, what each plugin adds and where its keys come from. Both cover every plugin
  the build bundles, so that the first instance of a service shows them before it is saved. A plugin that
  lists no names (DLNA) gets no form.
- Setting or clearing a credential needs re-auth. The value is sent once in the request body and
  is never logged or echoed back.

### Signing in to services

For plugins that sign in as a user (Jellyfin, D9), a saved instance's **Connection and keys** also
has **Sign in to services** ([ADR-031](../adr/ADR-031-admin-remote.md)).
**Sign in with Quick Connect** shows a code to approve on a phone or computer already
signed in to the service, and waits; **Sign in with a password** sends the password to the service
once. Either way only the service's token is kept, in the credential store, and the instance
restarts with it. The plugin's warnings about the account's settings (for example an administrator
account, or a child's account without a parental rating) are shown afterwards. **Sign out** tells
the service, so the hub leaves its device list, and forgets the token.

### Web sign-ins

Web apps such as YouTube, Kids TV and Jellyfin's web client sign in inside their own page on the
panel, and the account stays in that instance's partition on the hub (ADR-014). Each such
instance's **Connection and keys** has **Sign out and clear site data**
([ADR-031](../adr/ADR-031-admin-remote.md)).
After a confirmation in the page and re-auth, it empties the partition: every account in it is
signed out on the hub, and its apps start over at their start page. The remote never sees the
partition's contents.

## Updates (R6)

This reuses [ADR-026](../adr/ADR-026-packaging-and-updates.md) (accepted). The admin
remote adds no second update path.

- The page shows the installed version, the last check and its time, and the newest release's
  version, notes and size. A check downloads nothing
  ([ADR-045](../adr/ADR-045-updates-when-asked.md)).
- **Check now** runs `system.checkUpdates()`.
- **Skip this version** stops the notice on the panel and the Overview page. The version can still
  be installed, and skipping can be taken back.
- **Download and install** (re-auth) downloads and verifies the package, showing its progress, then asks the helper's `update.install` operation to install it. The helper
  checks the signature and hash again. The kiosk restarts, so the admin server restarts too. The
  page follows each step, waits for the hub and reloads itself, still signed in. A failure is
  shown with its reason.
- **Roll back** (re-auth) appears only when ADR-026 allows it.
- **Where updates come from:** the GitHub repository (`updates.repository`; the official one
  when unset, with **Use the official repository** to go back) and an optional token for a
  private repository (`hub:updates` / `token`), saved through `config.update` and
  `credentials.set`. The page says that releases must be signed with the key the hub was
  installed with.
- The quiet hour from ADR-026 (`updates.quietHour`) is set in the configuration.

## Health and logs (R7)

### Health

The page shows the existing `health` state tree (design 9) without changes:

- each plugin instance: `ok`, `degraded` or `down`, with the reason and the time it changed;
  Retry and Restart;
- core: event-loop lag, safe mode, database status;
- connections: MQTT broker, and each provider's last success;
- credential storage mode (ADR-014) and the admin remote's own state;
- host figures the hub can read without root: disk free on the data volume, memory, load, CPU
  temperature (`/sys/class/thermal`) and uptime.

### `/healthz`

`admin.healthz: true` (default `false`) adds an unauthenticated `GET /healthz` for Home Assistant
or an uptime monitor. It answers `{"status":"ok"}` or `{"status":"degraded"}` with status 200, or
`{"status":"down"}` with status 503. It reveals nothing else. `allowFrom` and the proxy rules still
apply, and it is served only while the admin server is running.

### Logs

- **Live log:** the core's `LogBuffer` (1 000 entries, already redacted), streamed as entries
  arrive, with filters for level, scope and text.
- **Earlier boots:** a new helper operation, `logs.journal`, returns up to 5 000 lines from the
  journal of `skyhold-kiosk.service` and `skyhold-system.service` only, since a given time.
  The admin host runs the same redaction on the lines before sending them.
- **Download** saves the filtered view as JSON lines.
- **Record from** (setting `logLevel`, admin-only): the least severe entries the hub keeps at all,
  in the buffer and the journal. **Warning** by default, so a working hub's log stays short;
  **Info** adds what the hub does (display power, doorbell timings), and **Debug** adds what ran
  whenever the core was held up. Each "held up" warning carries `cpuMs`, the CPU time the process
  used in that window: close to the stall when the core was busy working, small when it was
  waiting on something. `gcMs` is how much of it went on garbage collection, and at Debug the
  entry after it counts each plugin's messages in the window.

## Settings PIN (R8)

The PIN is mainly a child lock, so the administrator manages it like any other setting.

- **Set or change** (re-auth): enter a new PIN twice. The current PIN is not needed.
- **Remove** (re-auth): turns the PIN off, the same as `SKYHOLD_RESET_PIN=1`.
- **Clear lockout**: ends a wrong-entry backoff without changing the PIN.
- The PIN is stored as a PBKDF2 hash in the `pin` document. Each change goes in the audit
  log, never the PIN itself.
- Design 8's rule ("never over MQTT or from a plugin") is unchanged. The admin remote becomes a
  second permitted route alongside the host. ADR-031 records this.

## System

- **Restart Skyhold** (re-auth) restarts the kiosk unit through the helper. **Reboot the host**
  (re-auth) uses the existing `reboot` operation (design 7.2). The GUI reconnects afterwards.
- **Backup download** (re-auth) produces the existing backup format (design 7.4). The
  administrator may enter a backup passphrase, which ADR-014 requires for credentials to be
  included.
- **Backup restore** (re-auth) is described [below](#restoring-a-backup).
- **Diagnostics bundle** downloads one gzipped JSON file for bug reports: app, Electron, OS and
  kernel versions; a hardware summary; the effective configuration with every secret replaced by
  "set" or "not set"; a health snapshot; the last 1 000 log entries; and the journal since boot.
  All of it goes through the log redaction. It leaves out the audit log, addresses and web widget
  data.
- **Storage housekeeping** shows the data directory's size by part (database, update downloads,
  configuration backups, web widget partitions per instance) and free space. It can clear update
  downloads (keeping the package that rollback needs), delete older configuration backups, and
  compact the database. Web widget partitions link to each instance's existing **Sign out and
  clear site data**.

### Restoring a backup

The remote can restore a backup made on this hub or another one. It is the only place that can
(design 7.4).

1. **Upload.** The administrator chooses a backup file (at most 100 MB). The hub checks its format
   and data versions (ADR-009). A backup from a newer Skyhold version is refused.
2. **Summary.** The GUI shows when and where the backup was made, its Skyhold version, and what
   it contains: settings, layouts, plugin instances, and whether credentials are included.
3. **Passphrase.** If credentials are included, the administrator enters the backup passphrase
   (ADR-014). A wrong passphrase stops the restore before anything changes. The administrator may
   instead restore without credentials, and enter them on each instance's card afterwards.
4. **Safety copy.** Before changing anything, the hub copies its current database,
   `config.jsonc` and credential store to `restore-backup/<timestamp>/` in the data directory. It
   keeps the newest 2 copies. **Undo last restore** on the same page puts the copy back.
5. **Restore and restart.** The hub restores the data, re-wraps credentials with this device's key
   provider (ADR-014), and restarts. The GUI reconnects and shows the result.

Some things are never restored, so the remote stays reachable and nothing sensitive moves
unexpectedly:

- the current `admin` section of `config.jsonc`, the admin account and its sessions;
- web widget sessions (ADR-014), so each web widget account signs in again;
- the TLS certificate and `secrets.env`, which are host files.

The restore and its outcome go in the audit log.

## Admin operations

The admin host's dispatcher accepts only these operations. They are not commands, and no other
channel can reach them.

| Area        | Operations                                                                                                                                                             | Re-auth                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Account     | `account.status`, `account.changeUsername`, `sessions.list`, `sessions.revoke`, `sessions.revokeAll` (a password change is `POST /api/password`)                       | Username change                                                                  |
| Overview    | `overview.read`                                                                                                                                                        |                                                                                  |
| Config      | `config.read`, `config.update`, `config.history`, `config.restore`, `config.testConnection`                                                                            | `config.update` if it changes `admin`, `mqtt`, grants or a key; `config.restore` |
| Credentials | `credentials.status`, `credentials.set`, `credentials.clear`, `credentials.acknowledgePlaintext`                                                                       | Set, clear, acknowledge                                                          |
| Settings    | `settings.read`, `settings.update`, `panel.read` (mounting, zones, dock height, sound files)                                                                           |                                                                                  |
| Sound       | `audio.read`, `audio.select` (the output; the levelling is in `settings.update`)                                                                                       |                                                                                  |
| Apps        | `widgets.read`, `widgets.update`                                                                                                                                       |                                                                                  |
| Layout      | `layouts.read`, `layouts.setDefault`, `layouts.resetDefault`, `layouts.fitZones`                                                                                       |                                                                                  |
| PIN         | `pin.status`, `pin.set`, `pin.remove`, `pin.clearLockout`                                                                                                              | Set, remove                                                                      |
| Plugins     | `plugins.list`, `plugins.restart`, `plugins.lookup`                                                                                                                    |                                                                                  |
| Sign-in     | `signIn.status`, `signIn.start`, `signIn.poll`, `signIn.cancel`, `signIn.signOut`                                                                                      | Start, sign out                                                                  |
| Web sign-in | `webData.status`, `webData.clear`                                                                                                                                      | Clear                                                                            |
| Kiosk       | `kiosk.read`, `kiosk.apply`, `kiosk.confirm`, `kiosk.revert`                                                                                                           | Apply when it changes the GPU (`WLR_DRM_DEVICES`)                                |
| Satellite   | `satellite.read`, `satellite.check`, `satellite.install`, `satellite.update` (its name, microphone, echo cancellation and volume), `satellite.key`, `satellite.remove` | Install, key, remove                                                             |
| Updates     | `updates.status`, `updates.check`, `updates.install`, `updates.skip`, `updates.rollback`, `osUpdates.read`                                                             | Install, roll back                                                               |
| System      | `system.restart`, `system.reboot`                                                                                                                                      | Both                                                                             |
| Observe     | `health.read`, `logs.read`, `host.stats`, `logs.journal`, `audit.list`, and the `health` and `logs` watch topics                                                       |                                                                                  |
| Export      | `logs.export`, `diagnostics.export`, `backup.export`                                                                                                                   | Backup                                                                           |
| Restore     | `backup.status`, `backup.restore`, `backup.undoRestore`, and `backup.inspect` through `POST /api/upload/backup`                                                        | Inspect, restore, undo                                                           |
| Storage     | `storage.summary`, `storage.clearUpdates`, `storage.pruneConfigHistory`, `storage.compactDatabase`                                                                     |                                                                                  |

Each operation's arguments and result are typed in
[`contract.ts`](../../apps/shell/src/admin/contract.ts), with what each watch topic streams. The
GUI imports it as `@skyhold/shell/admin-contract`, and the dispatcher's table is checked
against it at compile time; each operation's JSON Schema still validates its arguments at run
time.

The protocol between the admin server and the admin host has four message types: `request`
(with an id, the session id, the operation and its arguments), `response`, `watch` (a topic such
as `health` or `logs`) and `update`. Its types are in
[`protocol.ts`](../../apps/shell/src/admin/protocol.ts).

## HTTP interface

All paths are under the server's origin. `/api/` answers JSON.

| Method and path                              | Purpose                                                                      |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /`, `/login`, `/account/…`, `/assets/…` | The GUI. Static files from the `apps/admin` build, confined to its directory |
| `GET /.well-known/change-password`           | Redirect to `/account/password`                                              |
| `POST /api/login`                            | `{ username, password }` → session cookie, `{ mustChangePassword }`          |
| `POST /api/logout`                           | Ends the session                                                             |
| `POST /api/password`                         | `{ current, next }`                                                          |
| `POST /api/reauth`                           | `{ password }` → starts the 5-minute re-auth window                          |
| `GET /api/session`                           | The signed-in session: `{ username, mustChangePassword, reauthValid }`       |
| `POST /api/op/:operation`                    | Runs one admin operation with a JSON body; answers its result or an error    |
| `GET /api/events?watch=…`                    | Server-Sent Events for the watched topics                                    |
| `GET /api/download/:kind`                    | `logs`, `diagnostics` or `backup`, as a file download                        |
| `POST /api/upload/backup`                    | A backup file for `backup.inspect` and `backup.restore` (re-auth, 100 MB)    |
| `GET /healthz`                               | Only when `admin.healthz` is `true`                                          |

An error answers `{ error: { code, message, details? } }`. The `message` is English from the
hub's shipped text, the same text the audit and hub logs record. When the hub words the error for people, `details.says` holds
it as a message key with params ([ADR-043](../adr/ADR-043-health-text-in-locale-files.md)), and
`details.messages` holds one message per problem where the error lists several. The GUI shows
`says` in its own language, else its own wording for the `code`, else the English `message`.
Credential store problems and notices, update problems and the reason a rollback is not offered
carry the same kind of message beside their English text.

## Audit log

Each sign-in, failed sign-in, lockout, password or username change, session revocation,
configuration save or restore, credential change, PIN change, default layout change, update, rollback, restart, reboot
and backup download or restore adds an audit record. A record has the time, source address, operation and
outcome. Configuration saves include the changed paths but not the values. Records are kept in
the database, newest 1 000 only. The Security page shows them. Records never contain a secret.

## Configuration reference

**When the hub loads the file** ([ADR-042](../adr/ADR-042-partial-host-config.md)), it uses what is
valid and reports the rest as one `degraded` configuration problem, each part with what is used
instead (`webViews must be a whole number: using 3`), in the reader's language
([ADR-043](../adr/ADR-043-health-text-in-locale-files.md)). Any mistake in `admin` keeps the admin remote off
until it is fixed, rather than falling back to the defaults below. A broken plugin instance does
not start; the others do. Only a file that is not valid JSONC is ignored as a whole.

```jsonc
{
	"admin": {
		"enabled": true, // runs only once an initial password exists
		"port": 8443,
		"allowFrom": ["local"], // "local" and/or CIDR ranges
		"allowPublic": false, // must be true for a non-private range
		"username": "admin",
		"initialPasswordFromEnv": "SKYHOLD_ADMIN_PASSWORD",
		"sessionIdleMinutes": 30,
		"tls": "self-signed", // or { "certFile": "…", "keyFile": "…" }, or "off"
		"proxy": null, // or { "trusted": [...], "publicOrigin": "https://…", "only": true }
		"healthz": false,
	},
}
```

## Implementation

Checked end to end on a development machine: the Electron shell starts the server in its utility
process over HTTPS, and sign-in, the forced password change, operations, configuration saves,
Server-Sent Events and `/.well-known/change-password` work through it.

| Part                                           | Where                                                                                                                                                                                                                  | State                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin host, account, sessions, audit           | [`apps/shell/src/admin/host.ts`](../../apps/shell/src/admin/host.ts)                                                                                                                                                   | Built                                                                                                                                                                                                                                                                                     |
| Dispatcher (every admin operation)             | [`apps/shell/src/admin/operations/`](../../apps/shell/src/admin/operations/index.ts), one module per area                                                                                                              | Built                                                                                                                                                                                                                                                                                     |
| Operation and event types, shared with the GUI | [`apps/shell/src/admin/contract.ts`](../../apps/shell/src/admin/contract.ts)                                                                                                                                           | Built                                                                                                                                                                                                                                                                                     |
| Protocol (server and host)                     | [`apps/shell/src/admin/protocol.ts`](../../apps/shell/src/admin/protocol.ts)                                                                                                                                           | Built                                                                                                                                                                                                                                                                                     |
| Admin server and its utility process           | [`server.ts`](../../apps/shell/src/admin/server.ts), [`server-entry.ts`](../../apps/shell/src/admin/server-entry.ts)                                                                                                   | Built                                                                                                                                                                                                                                                                                     |
| Supervision, TLS loading, panel state          | [`remote.ts`](../../apps/shell/src/admin/remote.ts)                                                                                                                                                                    | Built                                                                                                                                                                                                                                                                                     |
| Writing `config.jsonc`                         | [`apps/shell/src/config-file.ts`](../../apps/shell/src/config-file.ts)                                                                                                                                                 | Built. A raw JSONC save keeps the administrator's text, comments included; a save from the forms writes the managed file                                                                                                                                                                  |
| GUI                                            | [`apps/admin`](../../apps/admin/)                                                                                                                                                                                      | Built. Forms for the hub, MQTT and its allowlist, plugin instances (settings as a form from the plugin's schema with JSON beneath, grants chosen from the plugin's requests, ADR-035) and display settings, plus the raw editor and history. Connection cards and the Apps page (ADR-031) |
| Buried panel page                              | **Settings › System › Advanced** ([`SystemSettings.vue`](../../apps/ui/src/dock/SystemSettings.vue))                                                                                                                   | Built                                                                                                                                                                                                                                                                                     |
| Certificate, firewall rule and first password  | [`skyhold-setup`](../../packaging/host/skyhold-setup), [`skyhold-firewall`](../../packaging/host/skyhold-firewall)                                                                                                     | Built: the package sets them up ([ADR-026](../adr/ADR-026-packaging-and-updates.md)). It asks for a first password at the first install; left empty, the remote stays off                                                                                                                 |
| Test connection (`probe`)                      | `config.testConnection`, [`PluginHost.probe`](../../packages/core/src/plugins/host.ts), [`sdk/probe.ts`](../../packages/sdk/src/probe.ts)                                                                              | Built: SDK minor version 1. Every plugin that connects to a service implements it; each plugin document says what it requests                                                                                                                                                             |
| URLs matched to their keys                     | `connections` in [`plugin-manifest.ts`](../../apps/shell/src/plugin-manifest.ts), [`ConnectionPanel.vue`](../../apps/admin/src/pages/ConnectionPanel.vue)                                                              | Built: SDK minor version 4 (ADR-031). UK Transit declares its four connections                                                                                                                                                                                                            |
| Settings choices (`lookup`)                    | `plugins.lookup`, [`PluginHost.lookup`](../../packages/core/src/plugins/host.ts), [`LookupSearch.vue`](../../apps/admin/src/pages/LookupSearch.vue), [`ChoiceSelect.vue`](../../apps/admin/src/pages/ChoiceSelect.vue) | Built: SDK minor version 5 (ADR-031). UK Transit and Seneschal answer it                                                                                                                                                                                                                  |
| Backup download, restore and undo              | `backup.*`, [the backup format](backup.md)                                                                                                                                                                             | Built. Backup download is a POST, so the passphrase never appears in a URL                                                                                                                                                                                                                |
| Install, roll back, journal, reboot            | `updates.install`, `updates.rollback`, `logs.journal`, `system.reboot`                                                                                                                                                 | Built through the `skyhold-system` helper ([ADR-032](../adr/ADR-032-system-helper.md)) and the updater (ADR-026); "not available" on hosts without the helper                                                                                                                             |
| Kiosk settings                                 | `kiosk.read`, `kiosk.apply`, `kiosk.confirm`, `kiosk.revert`                                                                                                                                                           | Built through the helper's `kiosk.*` operations, with the test and automatic revert of [ADR-032](../adr/ADR-032-system-helper.md). "Not available" without the helper or outside the kiosk                                                                                                |
| Voice satellite                                | `satellite.*`, [`apps/shell/src/satellite`](../../apps/shell/src/satellite/), [`SatellitePage.vue`](../../apps/admin/src/pages/SatellitePage.vue)                                                                      | Built through the helper's `satellite.*` operations ([`satellite.ts`](../../apps/system/src/satellite.ts)) and [the units of its own user](../../packaging/satellite/). The key is in no log or audit entry                                                                               |
| Restart Skyhold                                | `system.restart`                                                                                                                                                                                                       | The shell exits and systemd starts the unit again (`Restart=always`); in development it relaunches itself. The helper is not needed for this                                                                                                                                              |

Implementation decisions:

- Two operations share a name with a panel command (`settings.update`, `pin.set`). They are a
  separate namespace: the dispatcher's own table, which the command registry cannot reach. A test
  fails if another name starts to overlap.
- `/api/download/:kind` serves `logs` and `diagnostics` with GET. Backup download is
  `POST /api/download/backup`, because its passphrase must not appear in a URL.
- Plugin settings are a JSON editor per instance, with a hand-written form where a plugin has one
  (UK Transit). Forms generated from settings schemas follow [ADR-035](../adr/ADR-035-plugin-manifest.md).
- `SKYHOLD_ADMIN_TLS_DIR` replaces `/etc/skyhold/admin-tls` for development.

Not verified: anything on the appliance (the certificate from the setup script, the firewall
rule, the systemd credential, a real reverse proxy), password managers other than by the form
attributes, and the GUI by eye. [`e2e/admin.spec.ts`](../../apps/shell/e2e/admin.spec.ts) runs the real shell: first sign-in, the forced change, and a PIN set from the remote that the panel then asks for. No automated browser test drives the GUI pages yet.

## Future work (vx)

- **Keep comments in `config.jsonc`** when the hub saves it. This needs a comment-preserving
  JSONC editor, either written in-house or as a dependency with its own approval.
- **A second sign-in factor (TOTP, RFC 6238)**, which `node:crypto` can implement without a
  dependency. Worth having if `allowFrom` ever includes guest Wi-Fi or VPN ranges.

Out of scope, because the administrator is in the house: a panel
screenshot for remote support, and sign-in alerts over MQTT.

## Testing

- **Unit (admin host):** password hashing and constant-time checks; backoff timings; session idle
  and absolute expiry; the must-change-password restriction; the re-auth window; that every
  operation validates its arguments and writes an audit record without secrets; that the
  dispatcher refuses unknown operations; that no admin operation is in the command registry; the
  reset flow with `SKYHOLD_RESET_ADMIN`; staying off without an initial password.
- **Unit (admin server):** CIDR matching for IPv4, IPv6 and IPv4-mapped addresses, and `local`;
  refusal of public ranges; the lock-out guard; proxy rules (forwarding headers only from trusted
  addresses, `X-Forwarded-Proto` required, `publicOrigin` for `Origin` checks); cookie names with
  and without TLS; `Origin` and custom-header checks; static path confinement; security headers;
  `/healthz` content.
- **Unit (shell):** atomic configuration writes, revision conflicts, history and restore; refusal
  of secret-looking values; precedence between store, environment and file; diagnostics bundle
  redaction; backup restore (refusing newer versions and wrong passphrases, the safety copy and
  undo, keeping the admin section and account).
- **End to end (Playwright):** first sign-in, forced password change, editing a plugin URL with
  Test connection, setting a credential and seeing the instance restart, setting the PIN and
  seeing the panel ask for it, and a simulated update through the `dev-stub` adapter. A check that
  the sign-in and change-password forms carry the expected `autocomplete` values.
- **Not verifiable from a development machine:** the firewall rule and the certificate created by
  the maintainer script on a real appliance, the helper's journal, restart and update operations,
  behaviour across a real package upgrade, and a real reverse proxy. Check these on the laptop
  host.
