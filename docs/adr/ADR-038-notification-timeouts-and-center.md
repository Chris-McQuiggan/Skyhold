# ADR-038: Notification Timeouts and the Notification Center

## Status

Accepted

Date: 2026-12-11

[ADR-044](ADR-044-alarm-ringing-and-center-contents.md) amends what the notification center keeps
and the entry a repeated interrupt leaves.

## Context

[Design 4.4](../skyhold.md#44-notifications) had notices that stay until someone dismisses them,
and interrupts that never time out. An unanswered doorbell became a notice after 2 minutes and
then stayed on the panel until someone dismissed it, which could be hours later. Alarms already
timed out after 10 minutes. Only `info` toasts and notices or alarms that expired reached a short
missed list (the last 20, for 24 hours, in memory only), behind a dock chip that appeared only
while something was unseen. An expired interrupt was never listed, and a dismissed notification
left no record.

The household wants every notification to clear itself, with longer times for more severe ones
that the administrator can change. It also wants one place to see what happened, including after
a restart, with a badge for what nobody dealt with.

## Decision

### Every notification times out by default

Each urgency has a default timeout. The defaults rise with severity. The administrator can set
each urgency to anything from 1 second to 24 hours, in seconds, minutes or hours, or to never
time out:

| Urgency   | Default | Admin range               |
| --------- | ------- | ------------------------- |
| info      | `5s`    | `1s` to `24h`, or `false` |
| notice    | `5m`    | `1s` to `24h`, or `false` |
| alarm     | `10m`   | `1s` to `24h`, or `false` |
| interrupt | `10m`   | `1s` to `24h`, or `false` |

- A notification's expiry (`expiresAt`) is set when it is raised: from its own `timeoutMs` if the
  sender gave one (1 s to 24 h, as before), otherwise from the default for its urgency. An
  urgency set to never gives no expiry (`expiresAt: null`): those notifications stay until
  someone dismisses or acts on them, unless the sender gave its own `timeoutMs`. An interrupt set
  to never still downgrades to a notice, which then stays.
- An interrupt's timeout counts from the ring. Its downgrade still happens at `downgradeAfterMs`
  (doorbell: 2 minutes) when that comes first, and the resulting notice keeps the interrupt's
  expiry: the doorbell shows as an interrupt for 2 minutes and is gone 10 minutes after the ring.
- An update in place (same `key`) starts the timeout again, except for an interrupt, whose expiry
  stays counted from the first ring.
- An `info` toast raised during wipe mode still starts its timeout only when it can be seen.
- When the administrator changes the timeouts, notifications already showing keep their expiry.
- Media paused by an interrupt stays paused after it ends, as before. **Resume** is on the
  downgraded notice while it shows, and in Now playing afterwards.

### The administrator sets the timeouts

The `notifications` section of `config.jsonc` holds `timeouts`, with `info`, `notice`, `alarm`
and `interrupt`. Each is a whole number with its unit, `s` (seconds), `m` (minutes) or `h`
(hours), such as `"30s"`, `"10m"` or `"2h"`, or `false` for never. Every value names its unit,
so the file reads plainly whichever unit each one uses; anything over 24 hours is refused. A field left out uses its default. The admin remote's
Configuration page offers each as its default, a number with a unit (seconds, minutes or
hours), or never, and applies a save at once, without a restart. Any order is
accepted and used as set, for example a notice that shows longer than an alarm: the administrator
decides, and neither the page nor the hub refuses or adjusts it. Only the range of each field is
checked. The panel's own settings do not show the timeouts.

### The notification center replaces the missed list

- The core keeps a history (`notifications.history`) of every notification that has ended, newest
  first: its title, body, urgency as raised (a downgraded doorbell is still an interrupt), source,
  when it was raised and ended, and how it ended (`dismissed`, `acted`, `expired`, `replaced`).
  `info` toasts raised from the UI confirm what the person at the screen just did, and are left
  out.
- An entry stays until it is archived: one at a time (`notify.archive` with an `id`) or all at
  once (`notify.archive` without one). Archived entries are deleted; there is no archive view.
  The core keeps at most 100, archiving the oldest first, and archives entries 7 days after they
  ended by itself.
- The history is saved as the `notification-history` document and survives a restart. It is
  about recent days, so it is left out of backups and `DOCUMENT_VERSIONS`. Camera pictures are
  never saved.
- An entry that ended without anyone dismissing or acting on it (`expired`, or `replaced` by a
  new ring or by eviction) is **unattended** and counts as unseen. Dismissing on the panel, a
  dismiss from MQTT (for example a Home Assistant automation clearing it) and an owner ending it
  (a timer dismissed elsewhere) all count as dealt with.
- **Badge:** the number of unseen unattended entries shows on the dock's **Apps** button and on
  the center's button. Opening the center marks them seen (`notify.seen`), as does anything that
  ends while it is open. Seen entries stay listed until archived.
- **Where:** the center opens from **Apps**, beside **Wi-Fi**, as an overlay. It lists the
  notifications showing now, which can be dismissed there, then the ended ones with how they
  ended and **Archive**, and **Archive all**. The dock's **Missed** chip is removed.
- `notify.archive` is UI-only, like `notify.seen` and `notify.act`. The v1 exposure table is
  unchanged.

## Consequences

### Benefits

- Nothing stays on the panel for hours unless the administrator chooses that; by default the
  most severe notifications stay longest.
- One place shows what happened, including dismissed notifications and unanswered doorbells, and
  it survives a restart.
- The badge sits on a button that is always there, instead of a chip that comes and goes and
  shifts the dock's launcher.

### Costs

- A notice that someone needed to act on now disappears after 5 minutes unless the sender sets a
  longer `timeoutMs`. Senders that relied on notices staying (for example the core's own
  "running slowly" notice) now time out into the center.
- The history is a new persisted document with a size bound to maintain.
- An unanswered doorbell's **Resume** leaves the screen with the notice after 10 minutes. Media
  stays paused and is resumed from Now playing instead.

## Alternatives Considered

### A separate timeout only for the downgraded doorbell notice

This was the first fix proposed for the doorbell. It leaves every other notice on screen
indefinitely, and gives the doorbell a timing rule that no other notification follows.

### Keep the history in memory only

This is simpler and needs no document, but a restart (an update, or a power cut) would lose what
happened while nobody was looking, which is when the center matters most.

### Require the timeouts to rise with severity

A save with a more severe urgency timing out sooner was refused at first. The administrator may
have a reason for any order, so it is accepted as set.

### Clear the badge only when entries are archived

This would make the household archive every entry to clear the badge. Opening the center already
shows that someone has looked.
