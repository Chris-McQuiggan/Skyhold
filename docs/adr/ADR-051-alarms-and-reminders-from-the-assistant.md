# ADR-051: Alarms and Reminders Come From the Voice Assistant

## Status

Accepted

Date: 2026-12-30

## Context

People set alarms and reminders by voice, and look for them on the nearest screen: what was said while
nobody was in the room, and what is set for tomorrow.

- Seneschal is to keep both as events in a Home Assistant calendar, to ring and say them, and to tell
  displays what is due and what is coming
  ([its ADR-034](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/docs/adr/ADR-034-alarms-and-reminders-in-a-calendar.md)).
- The hub has timers (design 4.5) and notifications (design 4.4), but no alarms or reminders of its own. A
  notice that nobody dismisses is already kept in the notification center, and counted on the badge.
- The Calendar widget shows what the household has planned. An alarm for every working day would fill it, and
  nobody looks there for an alarm.

## Decision

- **The hub keeps none of its own.** Alarms and reminders come from a provider, through a provider-neutral
  capability. The first is the voice assistant's plugin. A hub without a provider shows nothing of this.
- **A reminder that is due is a notice:** what it says, whom it is for and its time, with the buttons **Done** and
  **In 10 minutes**. It turns the display on. The assistant says it aloud in the room, and where it cannot, because no
  satellite is there, the hub chimes once at the **Notifications** volume. In a quiet time of the room the notice
  does neither.
- **What nobody answers goes to the notification center** when the notice times out, as any notice does. What was
  missed while the assistant was away shows as a notice too, with the time that it was for.
- **One answer is enough.** **Done** on the panel tells the assistant, which does not say it again. When somebody
  answers by voice or on another display, the notice goes by itself and does not count as missed.
- **An alarm rings as a timer** on the satellite's list ([ADR-049](ADR-049-one-timer-source.md)). The panel shows and
  stops it as any timer, and offers to snooze it in place of another minute.
- **An app and an element, Reminders,** show what is coming: alarms and reminders together, the soonest first, each
  with its days, its room and whom it is for. The app adds, changes and cancels them. One that repeats is changed or
  left out only for the next time, or always, as people choose.
- **By touch only.** The commands behind the buttons and the app are open to `ui` alone. By voice the assistant does
  the same itself, and MQTT has no part in it.
- **The provider is right.** The panel shows what the provider reports, and a change as pending until the
  provider confirms it. While the provider is away, what is coming stays on the panel, marked as out of date, and
  cannot be changed.

### Amendment, 2026-12-31: requests for later

The assistant also keeps what it is to do at a time, such as "turn the lights off at ten". People look for those in
the same place, and want to stop one that they no longer want.

- **The app and the element show them too,** each with who will do it, among the alarms and reminders.
- **The app changes and cancels them.** The assistant tries what a changed one asks for before it takes it, as it does
  by voice. In this way touch reaches whatever the assistant may do, but only by changing a request that exists.
- **They are only made by voice.** The panel has buttons of its own for most of what can be asked for, and typing a
  request is slower than saying it.
- **Nothing shows when one is done.** The assistant says an answer or a failure in the room.

## Consequences

### Benefits

- A reminder that was said to an empty room is still there for whoever comes in.
- Voice, the panel and a phone show and change the same ones.
- The Calendar widget stays for what is planned.

### Costs

- A hub without a voice assistant has no reminders.
- They depend on Home Assistant, the assistant and the network. Only an alarm in its last minute rings without
  them, as a timer does.
- What a reminder says can be read by everyone who passes the panel. The assistant's administrator can keep them off
  it.
- A capability, five commands, an app and an element are to be built, and the assistant's part first.

## Alternatives Considered

### Reminders of the hub's own

They would work without a network or an assistant. But voice, a second panel and a phone would not know them, or the
hub would have to settle differences between two sets, which is the hardest part of ADR-049.

### Reading the assistant's calendar through the Home Assistant plugin

The events can be read already. But the hub would have to know how the assistant writes them, in the household's
language, and decide by itself when one is due. A reminder that was answered by voice would stay on the panel, and
one that was answered on the panel would be said again.

### Only in the Calendar widget

Nothing to build, and no place to look for them: they would be lost among what is planned, and could not be changed,
since the calendar is read-only.

### Behind the dock's Timer button

It is there to start a timer in two taps. A list with days, rooms and people would be in the way of that.
