# ADR-045: Updates Are Downloaded When Asked For

## Status

Accepted

Date: 2026-12-27

Adds to [ADR-026](ADR-026-packaging-and-updates.md) and [ADR-031](ADR-031-admin-remote.md), whose
decisions stand. It changes the [admin remote design](../architecture/admin-remote.md#sessions),
where every restart ended all sessions.

## Context

The daily check downloaded each new release at once, about 100 MB, whether or not anyone wanted
it. Nothing said how large it was or how far it had got, so a slow download looked like a fault.

A new version stayed on the panel's status list until it was installed. A household that did not
want that version had no way to stop being reminded of it.

Installing restarts Skyhold, and with it the admin remote. The administrator's page did not notice
that the hub was back, and everyone was signed out, so the person who had just pressed Install had
to reload and sign in to see whether it had worked.

## Decision

### Checking and downloading are separate

- A check reads only what GitHub says about the latest release: its version, notes and size. It
  also says at once when this hub could not install it, for example because the signing key is
  missing.
- The package is downloaded when someone asks to install it, on the panel or the admin remote.
  Downloading, verifying and installing are one action. What is verified, and by whom, is
  unchanged.
- The optional quiet hour now downloads as well as installs.
- Both screens show each step as it happens, and a download's size and progress.

### A version can be skipped

- Skipping stops the notice for that one version on the panel and the admin remote's Overview.
  The version stays on offer wherever updates are shown, and skipping can be taken back there.
- The next version is announced as usual. The quiet hour never installs a skipped version.
- On the panel, skipping needs the settings PIN when one is set, as installing does. It is not
  available over MQTT or to plugins. On the admin remote it is recorded in the audit log.
- The choice belongs to this hub, so it is not in backups.

### The admin remote comes back by itself

- After an install, a rollback, or a restart or reboot asked for from the admin remote, the page
  waits for the hub and reloads itself.
- Admin sessions carry over the restart that an install or rollback makes, and no other. The hub
  stores them just before it, and the next start uses them once, within 30 minutes, then deletes
  them.
- Only a hash of each session's token is stored, so what is on disk cannot be used to sign in.
  The usual expiry still applies, operations that need the password ask for it again, and a
  session signed out while waiting stays signed out. A session on the initial password is not
  carried over.

## Consequences

### Benefits

- Nothing large is downloaded without someone asking for it.
- A long install shows that it is working, and ends on a page that shows the result.
- A version nobody wants is mentioned once.

### Costs

- Installing takes longer from the press, since the download is no longer done beforehand.
- A download that would fail is found out only when someone tries to install.
- Someone who skips a version with a security fix is not reminded of it until the next one.
- A sign-in can now outlast one kind of restart, which used to end every session.

## Alternatives Considered

### A separate Download button

Lets someone download now and install later. The restart is the only part worth timing, and it
takes about a minute; two buttons and one more state were not worth that.

### Keep sessions over every restart

Simpler to explain, but a restart is also how someone at the machine ends every session, and
sessions would then always be on disk.

### Skip by hiding the notice for a while

Suits "not today", but the notice returns for a version the household has already decided against.
