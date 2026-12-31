# ADR-048: A Voice Satellite on the Hub

## Status

Accepted

Date: 2026-12-28

## Context

Voice needs a microphone in the room. The hub is already there, with a speaker, so an administrator
may want it to be the voice satellite as well. That is useful with any assistant in Home Assistant,
its own included.

Linux Voice Assistant, the Open Home Foundation's satellite, makes a Linux computer into one. Its makers
support it in Docker, sharing the sound of whoever is signed in. Three things about that do not suit the
hub:

- **Docker** is a second root service and a large download, for one Python program. The program does
  not need it: its container is itself Debian 13, and everything it depends on is published ready-built
  for both of the hub's processors. A trial on Debian 13 installed it that way in about 130 MB, and
  Seneschal's checks ran it so with virtual sound
  ([the pull request](https://github.com/Chris-McQuiggan/Seneschal/pull/105)).
- **Sound the hub does not control.** The satellite would play straight to the speaker, at its own level,
  over the hub's media and alarms.
- **Root.** Skyhold's plugins may not start programs or act as root (ADR-012), and the root helper has a
  short, fixed list of operations (ADR-032).

The satellite's makers publish releases as source code on GitHub. There is no package, and the releases
are not signed. Its options change now and then: releases 2.0 and 2.2 each needed changes from
those who had set it up.

While it runs, the satellite also has an interface on the same computer, meant for lights and buttons.
It tells what the satellite is doing, what it heard, what it says and which timers it has. It can also
start and end listening, and switch the microphone off. It has no sign-in.

## Decision

### Who provides what

- **The satellite comes straight from its makers.** Nobody repackages it. Installing fetches the chosen
  release from its own project, and what it depends on from the Python package index.
- **Skyhold provides the setup,** in its own package, with the button, the settings, the status and the
  sound. Root never runs anything that was downloaded.
- **It needs no voice plugin.** The satellite belongs to Home Assistant, and any assistant there can use
  it. A voice plugin adds what an assistant can do on the panel. Removing one leaves the satellite as it
  is.

### Installing and updating

- **The administrator turns it on, in the admin remote.** It is off by default, asks for the password
  again and is written to the audit log. The panel, MQTT, voice and plugins cannot install, change or
  remove it.
- **Root does the fixed part only:** Debian's own packages, a user for the satellite and its service. The
  helper gains operations for this, and for status, the key and removal. They never take a command, a
  path or an address.
- **The satellite's own user does the rest.** Everything fetched is installed and run by a user with no
  other rights, confined by systemd to its own files, the network and the sound the hub gives it. It
  cannot read the hub's files or credentials.
- **Updates come from the makers too,** in the way Skyhold's own do (ADR-045): the hub looks for a new
  release, says so, and installs it when the administrator asks. The version before is kept, and comes
  back if the new one does not start.
- **An untested version is the administrator's choice.** Skyhold says which release it was tested with.
  A newer one is offered with a warning, not hidden.

### Sound

- **The hub owns the sound.** The satellite is given one speaker and one microphone, both made by the
  hub, through a connection of its own. It cannot see or use any other device. The hub's audio service
  does this, not a plugin, which cannot handle sound.
- **The hub decides where it is heard.** The assistant follows the chosen output, and has a volume of its
  own beside Media, Alarms and Notifications (ADR-036), which the panel and the administrator can set.
- **The hub lowers everything else** while the assistant listens or speaks, and brings it back after. The
  satellite says when, from the wake word on. For another satellite in the room, a voice plugin does.
  _Amended 2026-12-31:_ the administrator can have media go silent instead. It plays on either way.
- **An alarm is lowered too, and never silenced,** so that "stop" is heard over it. It stays audible, and
  comes back to its level when the assistant is done, or after a short limit if the assistant hangs. An
  alarm that starts while the assistant is speaking starts lowered.
- **The hub cancels echo,** since only it knows everything that is playing. A microphone that does this
  itself can have it turned off.
- **The display wakes when its speakers are needed.** A display's own sound goes while it is off. If that
  is the chosen output, the display wakes as soon as the wake word is heard, so that it is ready for the
  reply.
- **A request can follow the wake word in the same breath.** The satellite listens from the wake word on,
  not only after the sound that answers it.

### On the panel

- **The hub follows the satellite through its own interface,** so this works with any assistant. The
  panel shows when it listens, thinks and speaks. The microphone can be switched off there, and a touch
  starts a request without the wake word.
- **What was heard and what is said are on screen** meanwhile, in the same place and under the same
  switch as a voice plugin's ([ADR-047](ADR-047-voice-through-a-plugin.md)).
- **The hub ends a wait that nobody uses.** An assistant may have the satellite listen again after a
  reply, so that people can go on without the wake word. Home Assistant alone would wait up to 15 seconds
  for them to begin, with everything turned down. The hub ends that after a few seconds in which nobody
  has begun to speak, and at once while it plays something itself. It never cuts off someone who is
  speaking. _Amended 2026-12-31:_ after a question it waits for the answer also while something plays, which
  stays turned down meanwhile. A reply without a question still ends at once then.

### Safety

- **Nothing else on the hub reaches that interface.** It has no sign-in, so web apps, plugins and other
  programs are kept from it. The home network never sees it.
- **The satellite's key is a secret.** It is shown to a signed-in administrator who asks, and is never
  written to a log, an audit record or a backup.
- **Only the home network reaches the satellite,** on a host with Skyhold's firewall, as for the admin
  remote.
- **The panel comes first.** Installing is refused while an alarm rings. If it fails, what it changed is
  undone and the hub's sound is checked. A satellite that stops never affects the panel.

## Consequences

### Benefits

- One microphone, speaker and screen in a room, set up without a terminal.
- It works with Home Assistant's own assistant as well as with Seneschal.
- Fixes reach the satellite when its makers publish them, without waiting for Skyhold.
- No container service, and no satellite package for anyone to maintain.
- Voice, media and alarms never compete: one place sets their levels and order.

### Costs

- A release can break the satellite, and the setup then needs a change. Keeping the version before
  limits the harm.
- The releases are unsigned, so trust rests on GitHub and the Python package index. Running as a user
  with no other rights limits what a bad one could reach, but it does have the microphone.
- Skyhold keeps a setup of its own, beside Seneschal's for other computers.
- The hub gains sound work it does not do today: a virtual speaker and microphone, lowering and echo
  cancellation. Its delay and its cost on a Raspberry Pi 5 must be measured.
- A display can take seconds to wake and bring its sound back, so the first words of a reply may be lost.
  This must be tried on the hub. Another output avoids it.
- The interface for lights and buttons is another project's. If it changes, the panel stops showing the
  satellite until Skyhold follows, while the satellite goes on working.
- How web apps are kept from that interface must be tried on the hub before the satellite is offered.
- A microphone that is always on is in the room. It listens for its wake word on the hub, and sends
  sound to Home Assistant only after hearing it, and for a few seconds after a reply that people can go
  on from.

## Alternatives Considered

### Docker, as its makers support it

Built and tested: Seneschal has [a setup](https://github.com/Chris-McQuiggan/Seneschal/pull/102) for
it. It is right for a computer that already runs Docker, and too much for an appliance.

### Seneschal provides the setup

One script for every Debian computer, written and tested; Skyhold's starts from it. But the hub needs
other options than an ordinary satellite. It would depend on one assistant's project, and every change
would need both projects to agree.

### A Debian package of the satellite

Fits the way the hub is updated, and can be checked by signature. But every fix would wait for someone
to build and publish it, for two processors.

### Sharing the kiosk user's sound

No sound work in the hub. But the satellite could use every device, record the hub's own sound, and
speak over an alarm, and the hub could only guess when to lower its own sound.

### Following the satellite only through a voice plugin

The assistant knows the satellite's state from Home Assistant. That arrives later than from the satellite
itself, needs an assistant with a plugin, and can neither switch the microphone off nor end a wait.

### Only documentation: the administrator sets it up over SSH

Works with no change to Skyhold, and stays possible. It needs a terminal on an appliance that
otherwise needs none.
