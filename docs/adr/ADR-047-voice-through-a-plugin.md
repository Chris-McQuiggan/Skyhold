# ADR-047: Voice Reaches the Hub Through a Plugin

## Status

Accepted

Date: 2026-12-28

## Context

The design plans voice through an external assistant reached by a plugin, with its requests arriving
on the `voice` channel. Voice and the avatar may ship in any release and hold up none. The channel
exists in the core, but no command is open to it and nothing can use it.

Today every request a plugin makes arrives on the `plugin` channel. Those requests come from
software. A voice request comes from a person who asked for something, but whom the hub cannot
identify, and who may have been misheard. The two need different answers: opening an app is
reasonable for a voice and surprising from a data source.

Seneschal is the first assistant to offer a way in ([the plugin document](../plugins/seneschal.md)).
It has words of its own for what any display may do. A display says which of these it can do, adds
what is peculiar to it, and checks every request itself.

## Decision

- **A plugin may be a voice assistant.** It says so in its manifest, and the administrator sees it
  before turning it on. Requests such a plugin makes for a person arrive on the `voice` channel.
  No other plugin can use that channel.
- **Both checks still apply.** A request needs the command to be open to voice, and the instance to
  have been granted it. A plugin cannot grant itself anything, and offers the assistant only what
  passes both.
- **Voice is opened one command at a time**, in the design's exposure table. The first set is:
  - opening and closing any app, on a recipe, a list or a search where the app has them, and
    returning to the ambient layout;
  - opening or playing one of the results on screen;
  - playing, pausing, stopping, skipping and muting what plays on the hub, and the hub's media
    volume;
  - accepting a timer the panel offers, and starting, cancelling and silencing the hub's own timers
    while they are the ones in use ([ADR-049](ADR-049-one-timer-source.md));
  - moving through the open recipe's steps, and reading a step or the ingredients aloud.
- **"Stop" silences whatever is sounding.** A timer's alarm is dismissed. The doorbell and other alarm
  notifications go quiet and stay on screen, so that the camera picture is not lost.
- **Voice may wake the display** when the result is something to look at, or to be heard from the display's
  own speakers, which are silent while it is off.
- **A voice proves nothing.** The assistant may say who it thinks asked, and that only chooses between
  apps voice may open anyway, such as whose YouTube. Nothing behind the settings PIN is open to voice, and anything that
  needs confirming on the panel still waits there.
- **The assistant has the words for what any display could do.** Opening an app, choosing from the
  screen, the next step, the volume and ending an alarm are asked for in the same way of any display.
  For these, both the sentences and the replies are the assistant's. Skyhold says which of them it can
  do, and gives the names of its apps, lists and recipes. For what only Skyhold has, it brings sentences
  and replies of its own, in its locale files. What a request does is always Skyhold's to decide.
- **A request may be meant for something else.** "Pause", with nothing playing on the hub, may be for a
  speaker. The hub then passes it on, and its own answer is said only when nothing else takes the
  request. When the request is for the hub and it says no, the request goes no further: "next", at the
  end of what plays here, never skips a song on a speaker.
- **When several things fit, Skyhold names them,** and the assistant asks which.
- **Every reply has a type and facts.** The type is a fixed id, and the facts are the values in the
  reply, so that a character can say it in its own way. A reply that only Skyhold gives also has its
  whole text in plain words, so that there is always something to say. Refusals are replies too. Content
  that must be exact, such as a recipe's quantities, is a fact, never only text.
- **The panel shows who is answering, what was heard and what is said.** People then see at once that
  they were heard, and what was misheard. This is on by default, and the administrator can turn the
  words off. They are never kept.
- **The assistant is told what each command needs, and no more.** It always knows the names of the apps
  and lists, and what is on offer. While there is something to choose from on screen, it knows those
  titles, for "the second one". What is in front, such as the open recipe and its step, stays with the
  hub, which knows what "close that" means. Content is sent only in answer to a request for it. Each
  command's plugin document says what it sends, and approving the command approves that.
- **The panel answers for the panel.** Where the assistant has a skill of its own, such as recipes or
  music, Skyhold offers only what concerns its own screen and sound.
- **The core stays neutral.** Nothing in it names Seneschal, so another assistant can be another
  plugin.

## Consequences

### Benefits

- Voice follows the same rules as every other channel, and one table says what it can do.
- The hub needs no speech software of its own.
- People ask the panel as they would ask any display. Better wording reaches it without a release of
  Skyhold.
- One project weighs words for the panel against those for lights, speakers and timers.

### Costs

- What people can say, and in which languages, depends on the assistant. Seneschal understands only
  English today.
- An assistant without such words would need its plugin to bring them.
- Reply types become a contract: renaming one loses the words that an administrator wrote for it.
- Recipe names and steps, list names and what people search for reach the assistant's host.
- Anyone within hearing of a satellite can use the open commands, including through a television.
- Anyone in the room can read what was just said there.
- While the assistant's interface is unfinished, the two projects have to be upgraded together.

## Alternatives Considered

### Voice through MQTT or Home Assistant

The commands open to MQTT could be called by Home Assistant's own voice sentences today. But the
hub could not tell a voice from an automation, every sentence would be set up by hand in Home
Assistant, and "close that" would have no meaning.

### Voice requests on the plugin channel

Needs no new kind of plugin, but opens the same commands to every plugin that can be granted them.

### Skyhold brings every sentence

Keeps the words beside the commands. But the many ways of saying the same thing would be collected
again for each display and each language, and none could see what its words collide with: "stop" may
be for a timer, and "turn off the kitchen display" is not about the lights.

### Replies as finished text only

Simplest, but every character would say the panel's replies in the same flat words, or an LLM would
have to reword text it cannot check, quantities included.

### An assistant built into the core

Ties the hub to one assistant, and brings speech software onto a machine that is already busy.
