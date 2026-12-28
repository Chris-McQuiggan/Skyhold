# Seneschal Plugin

The canonical requirements are in [the design](../skyhold.md); this document adds
provider-specific detail. Keep shared capability contracts provider-neutral; put only this
provider's behaviour here.

## Purpose

[Seneschal](https://github.com/Chris-McQuiggan/Seneschal) is a local voice assistant for the
household, built on Home Assistant Assist. This plugin lets it control the panel by voice ("open
the calendar", "next step", "play the second one"). It also shows who is answering, what was heard
and what is said.

Seneschal has the words for what any display may do, and speaks. Skyhold says which of those things
it can do, gives the names of its apps, lists and recipes, and carries out each request by its own
rules. Each works without the other.

## Status

Approved. Nothing is built. Voice and the avatar may ship in any release and do not
hold up v1 (design 12). The decisions are in:

- [ADR-047](../adr/ADR-047-voice-through-a-plugin.md): how voice reaches the core;
- [ADR-048](../adr/ADR-048-voice-satellite-on-the-hub.md): the hub's own microphone, which works with
  or without this plugin;
- [ADR-049](../adr/ADR-049-one-timer-source.md): where timers live;
- [ADR-050](../adr/ADR-050-reading-web-app-results.md): choosing from a web app's results.

Seneschal has no release yet. Its side of the connection is built, and tested only with its own
example clients: this would be its first real display. What was read here is its repository on
28 December 2026, including pull requests that are still drafts
([what this depends on](#what-it-needs-of-seneschal)).

## Manifest summary

| Field             | Value                                                                         |
| ----------------- | ----------------------------------------------------------------------------- |
| Kinds             | `voice` (new, [ADR-047](../adr/ADR-047-voice-through-a-plugin.md))            |
| Provides          | `assistant.presence` (new, [phase 2](#phases))                                |
| Consumes          | None                                                                          |
| Command requests  | The [voice commands](#what-voice-can-do), each needing the instance's grant   |
| Network           | The host of the `url` setting, which the pairing code fills in                |
| Runtime libraries | None: Node's own `https` makes the connection (see [Connecting](#connecting)) |

## User experience

### What voice can do

Each command needs opening to the `voice` channel, and an administrator's grant. The plugin offers
Seneschal only those that have both. "New" marks what the core does not have yet.

The second column is Seneschal's name for the request. Its sentences, and many more ways of saying each,
are [in its guide](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/protocol/surface/README.md#what-any-display-may-do) once [#110](https://github.com/Chris-McQuiggan/Seneschal/pull/110) is merged.

#### Apps and the panel

| Someone says                                 | Seneschal asks for                                         | Command                                   | Notes                                                                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| "Open the calendar"                          | `core.app.open`                                            | `widget.open`                             | Any app in **Apps**, Kids TV and personal ones included. Hidden apps are not                                                              |
| "Close that", "close the calendar"           | `core.app.close`                                           | `widget.close`                            | "That" is the app last touched or opened                                                                                                  |
| "Go back to the main screen"                 | `core.screen.home`                                         | `layout.apply`                            | The ambient layout only                                                                                                                   |
| "Pause", "carry on", "stop"                  | `core.media.pause`, `core.media.resume`, `core.media.stop` | `media.pause`, `media.play`, `media.stop` | What plays on the hub. "Carry on with my book" is for a book that was paused here. Otherwise the request goes on to a speaker in the room |
| "Next song", "skip this", "previous track"   | `core.media.next`, `core.media.previous`                   | `media.next`, `media.previous`            | [What plays on the hub](#skipping-and-muting). Otherwise the request goes on, as above                                                    |
| "Turn it up", "set the volume to 40 percent" | `core.volume.up`, `core.volume.down`, `core.volume.set`    | `audio.volume`                            | The hub's **Media** volume, while the hub plays. Never the alarms' or the master                                                          |
| "Mute", "turn the sound back on"             | `core.volume.mute`, `core.volume.unmute`                   | `media.mute` (new)                        | [What plays on the hub](#skipping-and-muting), and never an alarm                                                                         |

#### Skipping and muting

- **Next** is whatever follows what plays here: a track, a chapter, an episode, a live channel or a YouTube
  video ([ADR-050](../adr/ADR-050-reading-web-app-results.md)). When Music Assistant plays here, its queue
  goes on to the next for every speaker in the group.
- **Previous** is always the one before. The panel's button starts the present one again first, but
  someone who says "previous song" means that song.
- **With none left,** what plays goes on, and the assistant says that there is no more. A cast from a
  phone that keeps its queue to itself cannot be skipped, and the assistant says that.
- **A mute** is for what plays just then. The panel's volume button shows it, and touching that turns the
  sound on again. It also ends when the volume is changed and when something else starts to play, but not with
  the next track. Alarms, the doorbell and the assistant are heard all the same.

#### Timers

The administrator chooses where timers live ([ADR-049](../adr/ADR-049-one-timer-source.md)). With this
plugin on, Home Assistant is preferred: "set a timer for ten minutes" is then Home Assistant's, and the
panel shows and rings what is on the list.

| Someone says                              | Seneschal asks for | Command                   | Notes                                                                           |
| ----------------------------------------- | ------------------ | ------------------------- | ------------------------------------------------------------------------------- |
| "Start the timer", "start the rice timer" | The offered timer  | `timer.suggestion.accept` | A timer offered on screen, such as a recipe step's. With several, it asks which |

Seneschal has no words yet for a display with timers of its own. Until it has, timers set by voice stay
on the satellite while the hub's own are chosen, and the admin remote says so.

#### Alarms

| Someone says               | Seneschal asks for   | Command                                 | Notes                                                                                                                                            |
| -------------------------- | -------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| "Stop", "be quiet", "mute" | `core.sound.silence` | `timer.dismiss`, `notify.silence` (new) | Ends a ringing timer. The doorbell or another alarm notification goes quiet and stays on screen, with its picture. Offered only while one sounds |

When several things sound at once, "stop" ends all of them, on every display in the room. When nothing
does, it stops what plays on the hub, and with nothing playing here either it goes on to whatever does.

#### Recipes

| Someone says                                 | Seneschal asks for                     | Command                           | Notes                                                                              |
| -------------------------------------------- | -------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------- |
| "Open the lasagne recipe"                    | `core.recipe.open`                     | `widget.open` with `recipe`       | Exists. If a few match, the assistant asks which. If many do, they are shown       |
| "Open tonight's dinner"                      | `core.meal.open`                       | `widget.open` with `meal`         | Exists                                                                             |
| "Show me lasagne recipes"                    | `core.recipe.search`                   | `widget.open` with `search` (new) | The Recipes app, with the results                                                  |
| "Next step", "go back a step"                | `core.recipe.next`, `core.recipe.back` | `recipe.step` (new)               | Moves the panel and reads the step aloud. Starts cooking if it has not             |
| "Next", "go back"                            | `core.screen.next`, `core.screen.back` | `recipe.step` (new)               | The same, while a recipe is open. Otherwise the request goes on to what plays here |
| "Read that step again", "what do I do now?"  | `core.recipe.read`                     | `recipe.read` (new)               | The step on screen. "Say that again" repeats the assistant's last reply            |
| "Read me the ingredients", "… for this step" | `core.recipe.ingredients`              | `recipe.read` (new)               | Of the open recipe, scaled as it is on screen. If another is named, passed on      |
| "How much butter do I need?"                 | `core.recipe.amount`                   | `recipe.read` (new)               | The same, for one ingredient                                                       |

#### Lists and searching

| Someone says                                   | Seneschal asks for | Command                                      | Notes                                                                                |
| ---------------------------------------------- | ------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------ |
| "Show me the shopping list"                    | `core.list.open`   | `widget.open` with `list` (new)              | The Lists app on that list. "What's on it" is Home Assistant's, which reads it out   |
| "Look for bike repairs on YouTube"             | `core.search`      | `widget.open` with `search` (new)            | YouTube's own results page, in the YouTube app of [the person who asked](#who-asked) |
| "Search the music for Abba"                    | `core.search`      | `widget.open` with `search` (new)            | The Music app, with results from Music Assistant                                     |
| "Search the audiobooks for Emma"               | `core.search`      | `widget.open` with `search` (new)            | The Listen app of [the person who asked](#who-asked)                                 |
| "Play the second one", "play the Halfords one" | `core.item.open`   | `results.open` (new)                         | Of the results on screen: plays a YouTube video, opens anything else                 |
| "Play a video about punctures"                 | `core.search.play` | `widget.open` with `search` and `play` (new) | Searches, then plays the first video. The reply names it                             |

A search shows results and plays nothing unless asked to. YouTube's results are read from its page as a
screen reader would ([ADR-050](../adr/ADR-050-reading-web-app-results.md)); if that fails, they are
still shown, to be chosen by touch. YouTube Kids is left out until it is known whether its site can be
opened on a search, and that a parent's choice to turn search off holds.

**Seneschal has words for more** than this: cameras, scrolling, turning pages, and switching the screen on
and off. The panel leaves them out until each is approved for voice ([future work](#future-work)).
Settings, the layout editor, deleting anything, typing into web apps and home controls stay closed.
Seneschal already controls the home through Home Assistant.

### Who answers what

**Seneschal** understands people and speaks: what was meant, who asked, the character's words,
repeating what it said, and anything that needs no screen or concerns another room. **Skyhold**
answers for its own screen and sound, and for what only it knows, such as the step a recipe is at.
Neither copies the other: where Seneschal has a skill, Skyhold adds only the panel's part.

| About          | Seneschal's own skill                                                                                                            | Skyhold's part                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Recipes        | `core.skill.mealie`: what is for dinner, planning, "do we have a recipe for…", ingredients of a recipe that is **not on screen** | Everything about a recipe **on screen**: opening, searching, steps                                    |
| Shopping       | Home Assistant and `core.skill.mealie`: adding to a list                                                                         | Opening a list                                                                                        |
| Music          | `core.skill.music_assistant`: playing, queueing, moving between rooms, "carry on with my book"                                   | Opening the Music app on a search, and pausing, skipping, muting and carrying on with what plays here |
| Audiobookshelf | A skill is planned: finding books, progress, carrying on. Until then, only books played through `core.skill.music_assistant`     | Opening the Listen app on a search, and later [playing on the hub what the skill found](#future-work) |
| YouTube        | None                                                                                                                             | Opening YouTube on a search, and playing from it                                                      |
| Timers         | Home Assistant and `core.skill.timers`: setting, stopping, other rooms                                                           | Showing and ringing them, and starting one the panel offers                                           |
| Volume         | Home Assistant: speakers in the room                                                                                             | The hub's media, while the hub is what plays                                                          |

`core.skill.mealie` says itself that opening a recipe belongs to the display, and reads and searches
through Home Assistant. The plugin does not talk to it: both end at the same Mealie, and use the
same reply types, so the assistant sounds the same either way.

### Who asked

Some apps belong to one person: their YouTube, their audiobooks. Seneschal can often tell who is
speaking, by their voice or because they said so.

- The administrator says which apps are whose, on the plugin's page, choosing from the people Seneschal
  knows. A new name for a person changes nothing.
- "Search YouTube" then opens the app of the person who asked. An app that is named, "Sam's YouTube",
  always wins.
- When Seneschal does not know, or the person has no app of their own, it is the one last used.
- This only chooses between apps that voice may open anyway. A voice proves nothing, so it never
  opens or allows anything more.
- Seneschal tells the panel who asked only for these commands, and only if its administrator turned
  that on for this display. Until then the page offers no people to choose from, and says why.

### On the panel

- **Who is answering.** A glance element shows the character, and whether they are listening, thinking or
  speaking. It follows the panel's own satellite, and any other in the room that has no display of its
  own.
- **What was heard, and what is said,** beside the character. The words heard appear at once, and the
  reply before it is spoken. Both go a few seconds after it ends, and are never kept. When nothing is said
  because the words were not meant for the assistant, they go at once.
- Apps open and close as if touched, following the usual placement rules. One opened by voice never
  covers an app that someone is using: the assistant says that the screen is in use.
- **Opening an app wakes a sleeping display.** So do starting a timer and moving through a recipe.
- **Anything to be heard from the display's own speakers wakes it too,** because its sound goes when it is
  off: reading aloud, media, and a reply when the hub is the satellite. The display then wakes at the wake
  word, to be ready for the reply. With another output, or a satellite with its own speaker, these leave
  the display asleep.
- After waking the display, the usual idle times apply. A voice request does not otherwise count as
  someone being at the panel.

## Configuration

One instance for each Seneschal server. Usually there is one.

Required:

- **Pairing code:** one line from Seneschal's **Display clients** page, which shows it once when the panel is
  paired. It is taken apart when it is pasted. The page then shows Seneschal's address (`url`) and the
  fingerprint of its certificate (`fingerprint`). The token (`token`, a credential) is stored encrypted
  (ADR-014) and never logged.

Optional:

- **Whose apps** (`people`): the personal apps of [each person](#who-asked).

There is no setting for the room or the satellite. The administrator says in Seneschal where the panel
is, when pairing it or later, and Seneschal tells the plugin.

**What was heard and said** is one setting of the hub's, in the admin remote, on by default. It covers every
source: this plugin and [the hub's own satellite](#the-hubs-own-microphone). While it is off, the plugin
does not ask for the words, so Seneschal sends none.

### The hub's own microphone

The admin remote can make the hub a voice satellite
([ADR-048](../adr/ADR-048-voice-satellite-on-the-hub.md)). That needs no plugin, and this plugin works
without it, with any other satellite in the room. With both:

1. The administrator sets the satellite up in the admin remote, adds it to Home Assistant, and pairs the
   panel with it in Seneschal.
2. People can then go on after a reply without the wake word. The plugin tells Seneschal that the hub can
   end a wait nobody uses (`ends_listening`), and Seneschal has the satellite listen for more by default.
   Its **Devices** page switches that off for a satellite.
3. The hub shows the words and the state of its own satellite as soon as the satellite gives them. What
   Seneschal sends about the same request adds the character, and is not shown twice.

## Integration

Seneschal's **Surface API**, version 0.2: JSON-RPC 2.0 over a secure WebSocket. Its
[guide](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/protocol/surface/README.md),
JSON Schemas and list of common requests are in Seneschal's repository under the MIT licence.

The API is at 0.x, so a change there may need a Skyhold release. The plugin says which versions it
speaks, and Seneschal chooses one. If it speaks none of them it lists its own, and the page says which of the
two has to be updated. The plugin keeps a copy of the schema it was built for, and its tests check every
message against it.

### Connecting

1. Connect to `/api/surface` over TLS, check that the certificate's fingerprint is the paired
   one, and only then send the token. A wrong certificate never sees it.
2. Send `hello` with the API versions, the hub's instance id and name, the namespace `skyhold`, and what the
   hub can do: `display`, `avatar` and `media`; `captions` while the words may be shown; `ends_listening`
   while the hub is its own satellite. When that changes, the plugin connects again.
3. Declare the commands that are open to voice and granted, by Seneschal's names for them. Then send the
   lists, what is not available now, and any open timer offers.
4. Keep those current as the panel changes, grouped so that Seneschal's limit of 10 updates a second
   is never reached. The commands themselves stay the same: only what is available, the lists and the
   offers change, because a change of commands makes Seneschal compile its sentences again.

The SDK's WebSocket can neither pin a certificate nor send a token, so it gains a function that can.
A trial with Node's own `https`, in the Electron version Skyhold ships, did both with no new
dependency.

### Names

| List         | What is in it                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`        | Every app in **Apps**, by its name on screen. Skyhold's own apps also have their English name, since Seneschal understands only English so far       |
| `search_app` | The apps that can be searched                                                                                                                        |
| `list`       | The lists in the Lists app                                                                                                                           |
| `recipe`     | Any words: Skyhold looks recipes up in Mealie itself                                                                                                 |
| `item`       | What is on screen to choose from, in the order shown, with the word for what each is ("video", "recipe"). Empty when there is nothing to choose from |

### Carrying out a request

The plugin turns `command.invoke` into a Skyhold command request on the `voice` channel. The core
checks the arguments, the exposure and the grant, exactly as for any other channel. Seneschal's own
view of what is available is never relied on. An answer is due within 5 seconds, so a slow search
opens the app first and says so.

| What happened                                       | Answer                                                                                                                                              |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| It was done                                         | `done`, with the [type](#replies) and its facts                                                                                                     |
| The hub has nothing to do with it now               | `passed`: "pause" with nothing playing, "next" with no recipe open. Seneschal tries its other skills and Home Assistant                             |
| Several things fit                                  | `ask`, naming up to ten. The assistant asks, and sends the request again with the one chosen                                                        |
| The panel says no, or something it needs is missing | `refused`, with the type: someone is using the screen, no such recipe, nothing after this song, Mealie does not answer. The request goes no further |

### Replies

Seneschal's characters each word a reply in their own way. They have words for everything in the tables
[above](#what-voice-can-do), so for those Skyhold names only the **type** and gives its **facts**.
[Seneschal's guide](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/protocol/surface/README.md#replies)
lists every type and its facts, also with [#110](https://github.com/Chris-McQuiggan/Seneschal/pull/110).

| About     | Types                                                                                                                                                                                                                 |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apps      | `core.app.opened`, `core.app.closed`, `core.app.none_open`, `core.app.unknown`, `core.list.opened`                                                                                                                    |
| Searching | `core.search.shown`, `core.search.running`, `core.search.nothing`, `core.video.playing`                                                                                                                               |
| Recipes   | `core.recipe.opened`, `core.recipe.unknown`, `core.recipe.none_open`, `core.recipe.step`, `core.recipe.first_step`, `core.recipe.last_step`, `core.recipe.ingredients`, `core.recipe.no_ingredient`, `core.meal.none` |
| Sound     | `core.media.stopped`, `core.media.nothing_playing`, `core.screen.no_more` (nothing to skip to), `core.sound.silenced`                                                                                                 |
| Timers    | `core.timer.started`                                                                                                                                                                                                  |
| The panel | `core.screen.in_use`, `core.screen.confirm` (someone must agree on the panel), `core.service.unreachable`                                                                                                             |

Pausing, carrying on, skipping, muting, the volume and the main screen need no type: the character says
that it is done.

- **Skyhold's own types** begin with `skyhold.`, as Seneschal's begin with `core.`. They carry the whole
  reply as text from the plugin's locale files, `en-GB` and `de-DE` (ADR-043), and every character says it
  within its general line: "Kitchen display declines, I'm afraid: …". There are three so far:
  `skyhold.failed`, when something went wrong; `skyhold.not_allowed`, when a grant was taken away a
  moment before; and `skyhold.cannot_skip`, when what plays has no next that the hub can reach.
- A recipe's steps and ingredients are facts, to be read exactly. A character may add words around
  them and must not reword a quantity, a time or a temperature.
- A reply names what was found ("Opening vegetable lasagne"), so that a mishearing is obvious.

### What leaves the panel

Seneschal is told what it needs to understand a request and answer it, and no more.

| When                                   | What                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Always, kept current                   | The names of the apps and lists, which of its commands can be used now, and the timers offered, by name |
| While there are results to choose from | Their titles, in order, so that "the second one" works. YouTube's included                              |
| Only in answer to a request            | The answer: a step's text, the ingredients, what was found                                              |

It is not told which app or recipe is open, calendar entries, what is on a list, photos, messages, or what is
playing. A command added later says here what it sends.

## What it needs of Skyhold

| Need                                                                                                         | Today                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Grants checked for the `voice` channel, as [ADR-047](../adr/ADR-047-voice-through-a-plugin.md) requires      | Checked for the `plugin` channel only                                                                                                                                                         |
| Command results with a type, facts and, when several things fit, the choices                                 | A command that fails gives a code and an English sentence                                                                                                                                     |
| For the plugin: the apps, lists, offers and results, and whether something plays, sounds or a recipe is open | The SDK offers none of these                                                                                                                                                                  |
| A volume that can be raised and lowered                                                                      | `audio.volume` sets a level only                                                                                                                                                              |
| Skipping whatever plays on the hub, without naming a speaker                                                 | The hub player's tracks and chapters, and a cast whose sender gave the next. For Music Assistant's queue the panel names the speaker, and the Watch app changes episode and channel by itself |
| A mute for whatever plays on the hub, which the panel shows and can end                                      | Only the hub player can be muted, and nothing on the panel shows it                                                                                                                           |
| A connection that pins a certificate and sends a token                                                       | The SDK's WebSocket can do neither                                                                                                                                                            |

## What it needs of Seneschal

None of this is merged yet. The first five are the version of the API that the plugin is written for, so
it waits for them.

| Need                                                                                             | Where                                                                                                                        | Until then                                       |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| One pairing code, and Seneschal telling the panel where it is                                    | [#100](https://github.com/Chris-McQuiggan/Seneschal/pull/100)                                                                | –                                                |
| Passing a request on, asking which, and refusals with a type                                     | [#103](https://github.com/Chris-McQuiggan/Seneschal/pull/103)                                                                | –                                                |
| Names beginning with `core.` for everything of Seneschal's                                       | [#106](https://github.com/Chris-McQuiggan/Seneschal/pull/106)                                                                | –                                                |
| Requests said politely, and choosing from the screen by name or place                            | [#108](https://github.com/Chris-McQuiggan/Seneschal/pull/108), [#109](https://github.com/Chris-McQuiggan/Seneschal/pull/109) | –                                                |
| **The words for what any display may do,** and each character's replies                          | [#110](https://github.com/Chris-McQuiggan/Seneschal/pull/110)                                                                | –                                                |
| **Who asked,** sent only with a command that says it needs it, once switched on for this display | [#104](https://github.com/Chris-McQuiggan/Seneschal/pull/104)                                                                | The app last used                                |
| **What was heard and said,** and the satellites in the room                                      | [#111](https://github.com/Chris-McQuiggan/Seneschal/pull/111)                                                                | Only the character, on the panel's own satellite |
| **Listening for more after a reply.** It carries a proposed decision                             | [#112](https://github.com/Chris-McQuiggan/Seneschal/pull/112)                                                                | The wake word before each request                |
| **Repeating the last reply,** "say that again"                                                   | [#113](https://github.com/Chris-McQuiggan/Seneschal/pull/113)                                                                | The recipe's step, if one is open                |
| **What is for dinner, and planning meals,** by voice                                             | [#99](https://github.com/Chris-McQuiggan/Seneschal/pull/99)                                                                  | Only what is on the panel                        |
| **Words for a display's own timers,** with a length: "set a timer for ten minutes"               | Not started                                                                                                                  | Timers set by voice are Home Assistant's         |

An LLM that words replies later cannot change a quantity or a time: Seneschal proposes to use its reply
only if every fact is in it as given ([#81](https://github.com/Chris-McQuiggan/Seneschal/pull/81)).

## Connection probe

**Test connection** connects with the unsaved settings, checks the certificate, sends `hello` and
disconnects.

| Result                | Meaning                                                                            |
| --------------------- | ---------------------------------------------------------------------------------- |
| Connected             | Paired. Shows Seneschal's version, and the room and satellite it has for the panel |
| Code not complete     | Part of the pairing code is missing: copy it again                                 |
| Certificate different | The fingerprint does not match; the token was not sent                             |
| Not paired            | The token was refused                                                              |
| Version not supported | Says which of the two has to be updated                                            |
| Already connected     | This pairing is in use, usually by the running instance: fine                      |

## Failure behaviour

| State      | Examples                                                | Behaviour                                                                                          |
| ---------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `degraded` | Seneschal restarting or unreachable                     | Reconnects by itself, waiting longer each time up to a minute. The panel works as usual by touch   |
| `down`     | Wrong certificate, token refused, version not supported | Stops trying until its settings change or someone chooses **Try again**. The admin remote says why |

A command whose app is not set up, such as recipes without Mealie, is not offered. The hub's own satellite
has its own state in the admin remote, which never affects the connection's.

## Phases

1. **Connection and apps:** the `voice` plugin kind with its grants, typed results, the pinned connection;
   apps, media with skipping and muting, volume, and "stop" for alarms.
2. **Who is answering:** the `assistant.presence` capability; a glance element with the character's portrait
   and state, what was heard and what is said; lowering the hub's media and alarms while a satellite
   listens or speaks.
3. **The hub's own microphone:** [ADR-048](../adr/ADR-048-voice-satellite-on-the-hub.md), a change of its own
   that needs no plugin and may come first. It uses the same element.
4. **Recipes, lists and offered timers:** the recipe commands, the `list` argument, and accepting a timer.
   Where timers live follows [ADR-049](../adr/ADR-049-one-timer-source.md), also a change of its own.
5. **Searching and people:** the `search` argument for Recipes, Music, Listen and YouTube, choosing from
   the results, playing a video and going on to the next, and the app of the person who asked.
6. **The avatar:** a moving character in the same element. Seneschal has it as unscheduled work, so
   it waits for that, and for a test of how smoothly a Pi 5 can draw it.

Each ends with qualification checks on the hub. None holds up v1.

## Future work

Each needs its own approval.

- Opening more of what Seneschal has words for: showing a camera, scrolling, turning pages, and
  switching the screen on and off.
- Moving within a song, a book or a video: "go back thirty seconds", "start it again". The hub can do this
  by touch. Seneschal has no words for it yet.
- Photos, the weather and a day in the calendar, by voice.
- Playing on the hub something a Seneschal skill found, such as the book "carry on with my book"
  means. The skill would find the item and Skyhold would play it, because only the hub can play on
  the hub. This suits the planned Audiobookshelf skill best, and should be agreed before that is
  designed.
- "Show me", for what a skill has just said, and "this", for what is on the panel.
- Searching YouTube Kids.

## Definition of done

- [x] This document and [ADR-047](../adr/ADR-047-voice-through-a-plugin.md) approved
- [ ] The exposure table in design 4.1 has the approved voice commands, and its test enforces them
- [ ] A request outside the grants or the exposure is refused, and neither is offered to Seneschal, with tests
- [ ] A wrong certificate never receives the token, with a test
- [ ] Every message sent and received is checked against Seneschal's schema in tests
- [ ] Every reply has a type and its facts, and Skyhold's own have text in each language, with a test that
      finds one missing
- [ ] With nothing playing, sounding or open, a request goes on to Seneschal's other skills, with tests
- [ ] "Next" acts on whatever plays on the hub, and at the end of it on no speaker elsewhere, with tests
- [ ] A mute shows on the panel, ends with a touch, and never silences an alarm, with tests
- [ ] A step and the ingredients are read as the panel shows them, scaled, with tests
- [ ] What is sent matches [What leaves the panel](#what-leaves-the-panel), with a test
- [ ] What was heard and said is shown and then gone, is in no log or saved state, and is neither shown nor
      sent while it is switched off, with tests
- [ ] Losing Seneschal changes nothing on the panel except its health item
- [ ] Checked on the hub with a real satellite
- [ ] The person who asked chooses only between apps voice may open, and is never logged, with tests
- [ ] A result is opened only if it is one of those on screen, with a test
- [ ] "Stop" is heard and obeyed over a ringing timer at full volume, and the alarm is never silent before
- [ ] With the display's speakers as the output, a reply after the display slept is heard in full
- [ ] With the hub as its own satellite, a wait that nobody uses ends in time, and nobody who is speaking is
      cut off
