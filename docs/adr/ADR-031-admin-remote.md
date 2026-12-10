# ADR-031: Admin Remote With Password Sign-In and a Separate Admin API

## Status

Accepted

Date: 2026-11-26

## Context

The hub needs administration without SSH or file edits: changing any configuration including URLs
and keys, installing updates, viewing logs and health, managing the settings PIN, restoring
backups, and setting up apps and plugin instances. It must be reachable from the LAN, use HTTPS or
a TLS-terminating proxy, work with password managers, and keep admin information out of everyday
panel use. It is a back door to settings that nothing else should reach.

Constraints: every panel action is a command scoped by channel (ADR-004); the core owns state;
runtime dependencies are limited (design 11), and Node.js has no WebSocket server or X.509
generation; `config.jsonc` never holds secrets and the hub never writes `secrets.env` (ADR-028);
updates go through `skyhold-system` (ADR-026).

## Decision

The [admin remote document](../architecture/admin-remote.md) has the details.

1. **Off until the administrator sets a password.** No default password. The initial password
   comes only from the variable named by `admin.initialPasswordFromEnv` (default
   `SKYHOLD_ADMIN_PASSWORD`, in `secrets.env`); without it the server does not listen. It
   accepts connections only from `admin.allowFrom` (default: the host's own subnets).
   `admin.enabled: false` keeps it off.
2. **One account, username and password.** A session signed in with the initial password can only
   change it. Only a PBKDF2-SHA-256 hash is stored. Reset needs root (`secrets.env` plus
   `SKYHOLD_RESET_ADMIN=1`). Forms use standard `autocomplete` values and
   `/.well-known/change-password` is served.
3. **HTTPS by default, or a TLS-terminating proxy.** The package creates a self-signed certificate
   with `openssl`; the administrator may supply one, turn TLS off, or use a proxy. Forwarding
   headers are trusted only from `admin.proxy.trusted`.
4. **Admin operations are a separate API, not commands.** An admin host in the shell main process
   owns sign-in, sessions, the audit log and one dispatcher. Each operation validates its
   arguments, checks re-auth where needed, writes an audit record and calls the owning service
   directly. Nothing in the command registry can reach an admin operation; a test fails if a name
   starts to overlap.
5. **Transport:** HTTPS requests and Server-Sent Events to the browser; a MessagePort between the
   server and the admin host. The server runs in a supervised utility process, so a failure never
   affects the panel.
6. **Settings PIN:** the remote can set, change or remove it and clear a lockout, after re-auth.
7. **`config.jsonc`:** the hub validates, refuses a stale revision, writes atomically and keeps 5
   earlier versions. Hand-written comments are not kept (vx).
8. **The panel cannot change the remote.** It shows read-only admin information only under
   **Settings › System › Advanced › Admin remote**.
9. **Backup restore** is remote only, with a safety copy that can be undone. A restore never
   replaces the admin section, the admin account, web widget sessions or host files.
10. **Plugin steps in short-lived processes.** `probe` (Test connection), `signIn` and `lookup` run
    as the only request to a short-lived copy of the plugin that never receives `hello`. Sign-in
    (Quick Connect or password) stores credentials straight into the ADR-014 store; the browser
    sees only a session-bound id and any code to display. Each step is audited with the instance
    and outcome only.
11. **Connections.** The Credentials page shows one card per instance with its URL(s), keys and a
    Test per connection. A plugin may declare `connections` in its manifest: for each, the key, the
    setting holding its URL and the only HTTPS `origin` allowed. The hub refuses to save or test a
    URL with another origin or embedded user info, so a key is never sent elsewhere. URLs stay
    settings in `config.jsonc`; keys stay in the credential store. Manifests and connections may
    carry `purpose` and `help` (where to get the key), shown on the card.
12. **Apps page.** Configured widgets and their source mapping, including glance-only apps such as
    Commute (ADR-029, ADR-034), are set up here, not on the panel.
13. **Web sign-ins.** **Sign out and clear site data** empties an instance's web partition with
    `session.clearData()` and starts its web widgets over (re-auth, audited). The partition is
    emptied, not deleted; a declarative instance keeps its declaration record.
14. **Settings forms.** A plugin's settings are edited as JSON, or with a form written for that
    plugin, backed by `lookup` for choices that only its service knows. UK Transit has one.
    Generated forms follow from settings schemas ([ADR-035](ADR-035-plugin-manifest.md)).

## Consequences

### Benefits

- Managed from any browser on the home network; no hub is reachable with a default password, and
  enabling the remote needs root on the host.
- Admin powers cannot leak to MQTT, plugins, voice or the panel through an exposure entry or grant.
- Service URLs and their keys are set up together, with the origin enforced.
- No new runtime dependency.

### Costs

- A listening service on the LAN; backoff, the forced password change and address checks limit it.
- Each admin operation must validate its own arguments; the dispatcher and its tests carry that.
- A second protocol besides the bridge.
- Browsers warn about the self-signed certificate until it is trusted or a proxy is used.
- The hub drops hand-written comments from `config.jsonc` on the first save.
- Restoring a backup or clearing a web partition from another room cannot be undone by the panel;
  confirmation, re-auth and the restore safety copy limit the damage.
- A hand-written settings form must change with its plugin's settings.

## Alternatives Considered

### Token pairing from the panel

Proves physical presence, but does not allow LAN-wide sign-in with a password manager. Requiring
the initial password in the root-only `secrets.env` proves control of the host instead.

### A default or generated password

A fixed default lets anyone on the LAN sign in first; one shown on the panel puts admin
information in everyday view.

### Admin operations as commands on an `admin` channel

Keeps "everything is a command", but a mistaken exposure entry or grant could expose an admin
power. A separate API makes that impossible.

### WebSocket through the `ws` package

A dependency outside the allowlist; a hand-written WebSocket server is more code to secure than
Server-Sent Events plus requests.

### Admin changes as a database overlay

Keeps comments in `config.jsonc`, but gives every setting two sources.

### Lookups through the running instance

Faster, but a disabled or failing instance would offer no choices, and it needs a route from the
remote to plugins outside the command registry.
