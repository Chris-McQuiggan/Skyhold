# ADR-052: The Panel Shows Calls, and the Satellite Carries Them

## Status

Accepted

Date: 2026-12-31

## Context

Seneschal is to connect calls between rooms and to people, over an exchange in Home Assistant
([its ADR-029](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/docs/adr/ADR-029-calls-over-sip.md),
[its calls document](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/docs/modules/skill-calls.md)). They are
made, answered and ended by voice or with a satellite's button. People also expect a screen in the room to say who
is calling, and to give them something to touch: to pick somebody to call, to mute themselves, to hang up.

- The room's satellite is the phone. It has the microphone, the speaker and the echo cancellation.
- Seneschal keeps the contacts, and calls nobody else.
- The hub has notices, a notification center and sounds of its own, and no part in telephony.

## Decision

- **The panel shows and steers calls, and carries none.** The sound goes between the satellite and the exchange.
  The hub has no telephony software, no phone account and no call audio.
- **Calls come from a provider,** through a provider-neutral capability. The first is the voice assistant's plugin. A
  hub without a provider, or whose room has no satellite that can make calls, shows nothing of this.
- **An app, Phone,** lists the rooms and people who can be called, by name. A touch calls one of them. There is
  **no number pad**: only those whom the assistant's administrator approved can be called, and the panel never learns
  their numbers.
- **An incoming call is shown over whatever is open,** with who is calling and the buttons **Answer** and **Decline**. It
  turns the display on. The satellite rings, and the hub makes no sound of its own. In a quiet time of the room there
  is no call to show, because the assistant puts none through.
- **During a call a bar stays on the panel,** whichever app is open: with whom, whether it is ringing, connecting or
  connected, for how long, and **Mute microphone**, **Mute speaker** and **Hang up**. A mute shows clearly for as long
  as it lasts and ends with the call.
- **A button is there only when it works.** The provider says what the satellite can do. One that cannot be muted from
  outside has no mute button, rather than one that does nothing.
- **The room goes quiet for a call.** What plays on the hub pauses when a call connects, and goes on afterwards if the
  call paused it. While it rings, media is lowered. Timers and alarms still ring, lowered as they are while the
  assistant listens.
- **A missed call goes to the notification center,** with who called and when, and **Call back** where they can be called.
  It stays there until somebody puts it away, or for as long as the administrator chooses: 30 days by default, longer
  than other notices, so that a call during a holiday is still there afterwards. Other notices never push it out. There is
  no other history.
- **By touch only.** The commands behind the buttons are open to `ui` alone. By voice the assistant does the same
  itself, and MQTT has no part in it.
- **The provider is right.** The panel shows the state that it reports, and a touch as pending until it answers. When
  the connection to it is lost during a call, the bar says that the call goes on and can be ended at the satellite.
- **No emergency calls.** The app has no button for them and says to ring from a phone.

## Consequences

### Benefits

- Whoever is in the room sees who is calling before answering, and can hang up without speaking over the call.
- The privacy of a call does not depend on the panel, which never has its sound.
- Another provider of calls needs no change in the app.

### Costs

- The panel is no phone by itself. Without a satellite that is one, it shows nothing.
- The hub's own microphone ([ADR-048](ADR-048-voice-satellite-on-the-hub.md)) is no phone, so a room with only that has
  no calls until it can be one. That would need a decision of its own.
- Muting depends on the satellite: the exchange that Seneschal supports first documents no action for it.
- Whoever stands at the panel can call anyone on the list, and passers-by can read who is calling. The assistant's
  administrator can keep people, or all of it, off the panel.
- A menu that asks for a key ("press 1 for…") cannot be answered.
- A capability, five commands, an app and a bar are to be built, and the assistant's part first.

## Alternatives Considered

### The hub as a phone

A SIP or WebRTC client on the hub could use its own microphone and screen, with video. It would add a media stack, an
account and echo cancellation next to the speakers that play the media, and would do what the satellite does already.

### The exchange's own card in a web widget

VoIP Stack has a card for Home Assistant's dashboards with a keypad and mute. It makes the browser a phone, needs the
hub signed in to Home Assistant, dials any number, and knows nothing of the notices, sounds and idle view of the panel.

### Through the Home Assistant plugin

The state of each phone can be read there. But the hub would have to know the exchange, which phone stands in the room
and who is approved, all of which the assistant knows, and a second exchange would need the work again.

### A number pad

It would let anyone call any number at the household's cost, against the assistant's rule that only saved contacts are
called.
