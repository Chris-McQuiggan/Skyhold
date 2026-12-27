# ADR-044: How Long Alarms Ring, and What the Notification Center Keeps

## Status

Accepted

Date: 2026-12-27

Amends [ADR-038](ADR-038-notification-timeouts-and-center.md): what the notification center
keeps, and the entry a repeated interrupt leaves.

## Context

A finished timer rang until someone stopped it, but not always audibly. The display turned off
after its usual period with nobody in the room, and a panel that plays through its display loses
its sound with the picture. The alarm went on, silently, when it was needed most. Media already
kept the display on for this reason; alarms did not.

An alarm that rings for hours in an empty house is not wanted either, and how long is right
differs between households.

The notification center also held entries that told nobody anything. A finished timer shows on
the panel until it is stopped, so its entry repeated what was already in view. A visitor who rang
again after the first ring went unanswered left one entry for each ring, each counted on the
badge. Some households do not want the doorbell there at all.

## Decision

### A ringing alarm can be heard

- While an alarm rings, the display stays on, as it does while media plays. It may dim.
- An alarm that starts to ring, or rings again after being quiet, turns the display on.
- A command that turns the display off while an alarm rings does not keep it off: the display
  comes back on. This is stronger than the rule for media, where the command is obeyed.
- After the display wakes, the chosen sound output is applied again until it is there, for about
  half a minute, because displays differ in how soon they offer their sound. The alarm moves to
  an output that comes back while it rings.

### The administrator sets how alarms ring

- **Ring for:** until dismissed (the default, as before), or a set time, after which the alarm
  goes quiet.
- **Ring again:** how long it stays quiet before it rings again, for the same length, until it is
  dismissed. The default is 5 minutes; it can be set to never.
- Both take the same times as the notification timeouts, 1 second to 24 hours, are set on the
  admin remote only, and apply at once, to an alarm already ringing too.
- They apply to finished timers and to other alarm notifications. An alarm notification still
  ends at its timeout, and stops ringing then. A finished timer has no timeout.
- Each alarm keeps its own rhythm, so a new one rings at once while an older one is quiet.
- The alarm shows throughout, ringing or quiet.
- The core decides when an alarm rings; the panel only plays it.

### What the notification center keeps

- **Finished timers** are never listed, neither among those showing nor among those that ended.
- **Interrupts**, such as the doorbell, are kept by default. The administrator can turn that off:
  they then leave no entry and no badge once they end. This covers every interrupt, because the
  hub does not know which ones are doorbells.
- **A repeated interrupt keeps one entry,** its latest. An interrupt with the same key counts as a
  repeat when it comes while the earlier one's unanswered notice still shows, or within a minute
  of the earlier one ending. That also covers a second route delivering a ring just after someone
  dismissed the first. Later ones are separate visits with their own entries.

## Consequences

### Benefits

- An alarm in an empty room is heard for as long as the household wants, on a panel with no
  speaker but its display.
- The badge counts things worth opening the center for.

### Costs

- With the default, an alarm nobody stops keeps the display on until someone does. Setting a time
  to ring for limits that.
- An automation that turns the display off while an alarm rings is overridden.
- The center no longer shows how many times one visitor rang, nor that a timer finished.

## Alternatives Considered

### Stop ringing after a set time by default

It would limit an alarm in an empty house without anyone choosing it, but would silently change
how existing hubs behave for something people rely on.

### Obey a command that turns the display off, as media does

Many households turn the panel off from an automation when a room empties, which is exactly when
an alarm would then go silent.

### Turn the center off for each notification source

More precise than one setting for interrupts, but it needs a list of sources to maintain, and the
doorbell is the only one anybody asked for.
