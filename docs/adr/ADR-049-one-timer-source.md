# ADR-049: Timers Come From One Chosen Source

## Status

Accepted

Date: 2026-12-28

## Context

The hub keeps its own timers (design 4.5). They work without a network and survive a restart, but only
the hub knows them: a voice assistant sets its timers elsewhere, and the panel does not show those.

Home Assistant has timer lists from 2026.12. Each voice satellite has one, holding many timers, and its
voice commands, dashboards, automations and other satellites all see them. A program can start, pause,
resume, extend and cancel timers on a list and is told of every change. The lists have limits:

- they exist only where a satellite provides one;
- they are held in memory, so a restart of Home Assistant loses them;
- a timer cannot be renamed, and does not say which recipe step it came from.

Showing both kinds at once would leave people guessing which one "stop the timer" means.

## Decision

- **Timers are a service with a source,** as media is. The panel, MQTT and other channels keep using
  the same timer commands and see the same timers, whatever the source. Sources are:
  - **This hub:** the timers it has today, and always available;
  - **a provider,** through a provider-neutral capability. The first is the Home Assistant plugin, with
    the timer list of this hub's satellite, or another list the administrator names.
- **Exactly one source is active.** The panel never mixes timers from two.
- **The administrator chooses,** in the admin remote: **Automatic**, **This hub** or a provider's list. A
  choice is always followed, with or without voice, and never changed by the hub.
- **Automatic prefers Home Assistant when a voice assistant is on.** It uses the satellite's list if a voice
  plugin is on and the hub's satellite has one, and this hub's timers otherwise. The admin remote says
  which is in use and why. Automatic is the default, so a hub without voice changes nothing.
- **Changing source moves the timers.** Those running or paused on this hub's list continue on the new
  source with the time they have left. Automatic changes only when no timer is running or ringing.
- **A source that is away is not replaced.** When Home Assistant cannot be reached, the hub carries on from
  a copy of the list:
  - running timers keep counting, ring on time and can be stopped;
  - a new timer runs on the hub, and is added to the list with its time left when the connection returns;
    changes made meanwhile are sent then;
  - Home Assistant forgets its lists when it restarts. Timers that were running ring all the same.
- **Only one copy of a list is kept,** so no timer is put back twice:
  - Where the hub is its own satellite ([ADR-048](ADR-048-voice-satellite-on-the-hub.md)), the satellite
    keeps it already: it counts and rings by itself, and settles differences when Home Assistant is back.
    The hub reads the timers there, and remembers only what was changed at the panel meanwhile.
  - For any other satellite, the hub it belongs to keeps the copy, and puts its timers back on the list after
    a restart of Home Assistant. It does not for a satellite that keeps its own, as Linux Voice Assistant
    does: that one still rings them, and one put back would be a second timer to it, so that cancelling it
    would leave the first to ring.
  - A hub that names another satellite's list shows and controls it only while Home Assistant is there.
- **Nothing the panel does today is lost.** Renaming, the recipe step a timer came from, and recent timers
  are kept by the hub beside the source's timer. Recipe steps still offer timers, which start on the
  active source.
- **The hub rings for its own timers, whatever the source,** with its own sound and settings. Stopping a
  timer at the panel stops the satellite ringing too, and the other way round. Where the hub is its own
  satellite, only the hub's alarm is heard. The satellite rings without a sound, because it then also hears
  "stop" without the wake word.
- **Voice follows the source.** With Home Assistant's timers, "set a timer" and "stop the timer" are the
  assistant's own and the plugin offers no timer commands, except accepting a timer the panel offers. With
  this hub's, the plugin offers them all.
- **It is not needed for v1.** It comes with voice, or after it.

## Consequences

### Benefits

- One set of timers in the house, seen and stopped from any room and from the panel.
- Voice and the panel never disagree about which timer is meant.
- A household without Home Assistant or voice keeps what it has.

### Costs

- For a satellite that is another device, the hub keeps a copy and settles differences after a break in the
  connection. This is the hardest part to get right, and needs tests for each order of events. A hub that is
  its own satellite does not need it, so it can come later.
- After a restart of Home Assistant, timers still running on a satellite that keeps its own, such as a hub
  that is its own satellite, cannot be changed by voice. They still ring, and can be ended at the panel.
- A timer cancelled elsewhere while the hub is cut off still rings on the hub.
- Timers from Home Assistant show the hub's name for them only on the hub.
- The names of timers started at the panel reach Home Assistant.
- Silencing a satellite from the hub, and the reverse, depends on a switch that not every satellite has. It
  must be tried on a real one.

## Alternatives Considered

### Home Assistant's timers only

The simplest rule, but a hub without Home Assistant or a satellite would have no timers.

### Both at once, marked by source

Shows everything, but the same words would mean different timers, and two alarms could ring for one
meal.

### Copying the hub's timers into Home Assistant

Keeps the hub in charge, but voice would need to know that a copied timer is changed somewhere else.

### Falling back to the hub's timers when Home Assistant is away

A timer already running would vanish from the panel at the moment it is most needed.
