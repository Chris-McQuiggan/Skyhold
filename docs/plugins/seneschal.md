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

Approved. Five of its [phases](#phases) are built: pairing; by voice, apps, what plays on the hub, its volume,
"stop" for whatever sounds, recipes, lists, the timers that the panel offers, searching in Music, Listen and
YouTube, playing a video, and the app of whoever asked; and on the panel, who is answering, what was heard and
what is said, and the alarms and reminders that Seneschal keeps. Voice and the avatar may ship in any release and do not hold up v1 (design 12). The decisions are
in:

- [ADR-047](../adr/ADR-047-voice-through-a-plugin.md): how voice reaches the core;
- [ADR-048](../adr/ADR-048-voice-satellite-on-the-hub.md): the hub's own microphone, which works with
  or without this plugin;
- [ADR-049](../adr/ADR-049-one-timer-source.md): where timers live;
- [ADR-050](../adr/ADR-050-reading-web-app-results.md): choosing from a web app's results;
- [ADR-051](../adr/ADR-051-alarms-and-reminders-from-the-assistant.md): where alarms and
  reminders come from;
- [ADR-052](../adr/ADR-052-calls-on-the-panel.md): calls on the panel.

Seneschal has no release yet. The plugin was tried on 29 to 31 December 2026 with Seneschal's `dev` branch
and a real Home Assistant, on a development machine, with typed requests and with a stand-in satellite that is
told what it heard. Recipes, lists, timers, searching and who asked were tried with typed requests and a real
Mealie, Music Assistant, Audiobookshelf and YouTube (signed out). Real speech, a real satellite, knowing people by their
voices, alarms and reminders on the panel, and the hub's hardware are [still to be checked](../qualification/voice.md).

## Manifest summary

| Field             | Value                                                                                                                                                                                                                                                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kinds             | `voice` ([ADR-047](../adr/ADR-047-voice-through-a-plugin.md))                                                                                                                                                                                                                                                         |
| Provides          | `assistant.presence`: who answers, and whether they listen, think or speak ([On the panel](#on-the-panel)), and which satellite is the panel's own. Their pictures come through the media path ([ADR-019](../adr/ADR-019-plugin-media-path.md)). `reminders`: [what is due and what is coming](#alarms-and-reminders) |
| Consumes          | None                                                                                                                                                                                                                                                                                                                  |
| Command requests  | The [voice commands](#what-voice-can-do) that are built, each needing the instance's grant                                                                                                                                                                                                                            |
| Commands          | `reminders.add`, `reminders.change`, `reminders.cancel`, `reminders.done` and `reminders.again`, which the core routes to it                                                                                                                                                                                          |
| Network           | The host of the `url` setting, which the pairing code fills in                                                                                                                                                                                                                                                        |
| Runtime libraries | None: the SDK's `connectSecure`, on Node's own `https`, makes the connection (see [Connecting](#connecting))                                                                                                                                                                                                          |

## User experience

### What voice can do

Each command needs opening to the `voice` channel, and an administrator's grant. The plugin offers
Seneschal only those that have both. All of this is built.

The second column is Seneschal's name for the request. Its sentences, and many more ways of saying each,
are [in its guide](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/protocol/surface/README.md#what-any-display-may-do).

#### Apps and the panel

| Someone says                                 | Seneschal asks for                                         | Command                                   | Notes                                                                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| "Open the calendar"                          | `core.app.open`                                            | `widget.open`                             | Any app in **Apps**, Kids TV and personal ones included. Hidden apps are not                                                              |
| "Close that", "close the calendar"           | `core.app.close`                                           | `widget.close`                            | "That" is the app last touched or opened                                                                                                  |
| "Go back to the main screen"                 | `core.screen.home`                                         | `layout.apply`                            | The ambient layout only                                                                                                                   |
| "Pause", "carry on", "stop"                  | `core.media.pause`, `core.media.resume`, `core.media.stop` | `media.pause`, `media.play`, `media.stop` | What plays on the hub. "Carry on with my book" is for a book that was paused here. Otherwise the request goes on to a speaker in the room |
| "Next song", "skip this", "previous track"   | `core.media.next`, `core.media.previous`                   | `media.next`, `media.previous`            | [What plays on the hub](#skipping-and-muting). Otherwise the request goes on, as above                                                    |
| "Turn it up", "set the volume to 40 percent" | `core.volume.up`, `core.volume.down`, `core.volume.set`    | `audio.volume`                            | The hub's **Media** volume, while the hub plays. Never the alarms' or the master                                                          |
| "Mute", "turn the sound back on"             | `core.volume.mute`, `core.volume.unmute`                   | `media.mute`                              | [What plays on the hub](#skipping-and-muting), and never an alarm                                                                         |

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
panel shows and rings what is on the list. A timer that is started on the panel is on the list too, so people can
ask how long it has left.

The list is the one of the panel's own satellite, which is the satellite chosen for it on Seneschal's **Display
clients** page. A room alone does not say which it is. The hub reads and changes the list through the
[Home Assistant plugin](home-assistant.md#timer-lists), and nothing else has to be set.

| Someone says                              | Seneschal asks for | Command                   | Notes                                                                           |
| ----------------------------------------- | ------------------ | ------------------------- | ------------------------------------------------------------------------------- |
| "Start the timer", "start the rice timer" | The offered timer  | `timer.suggestion.accept` | A timer offered on screen, such as a recipe step's. With several, it asks which |

Seneschal has no words yet for a display with timers of its own. Until it has, timers set by voice stay
on the satellite while the hub's own are chosen, and the admin remote says so.

#### Alarms

| Someone says               | Seneschal asks for   | Command                           | Notes                                                                                                                                            |
| -------------------------- | -------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| "Stop", "be quiet", "mute" | `core.sound.silence` | `timer.dismiss`, `notify.silence` | Ends a ringing timer. The doorbell or another alarm notification goes quiet and stays on screen, with its picture. Offered only while one sounds |

When several things sound at once, "stop" ends all of them, on every display in the room. When nothing
does, it stops what plays on the hub, and with nothing playing here either it goes on to whatever does.

#### Recipes

| Someone says                                                 | Seneschal asks for                     | Command                      | Notes                                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| "Open the lasagne recipe", "how do I make a fish pie?"       | `core.recipe.open`                     | `widget.open` with `recipe`  | If several match, they are on the screen, and up to ten are asked about. A recipe that is not there is passed on                |
| "Open tonight's dinner", "what's for lunch?"                 | `core.meal.open`                       | `widget.open` with `meal`    | At the planned servings. With several dishes, it asks which                                                                     |
| "Show me lasagne recipes", "what can I make with leeks?"     | `core.recipe.search`                   | `widget.open` with `search`  | The Recipes app, with [what is found](#finding-a-recipe)                                                                        |
| "Open the second one", "the chicken one"                     | `core.item.open`                       | `results.open`               | Of the recipes listed, whether they were asked for by voice or by touch                                                         |
| "Next step", "go back a step"                                | `core.recipe.next`, `core.recipe.back` | `recipe.step`                | Moves the panel and reads the step aloud. Starts cooking if it has not                                                          |
| "Next", "go back"                                            | `core.screen.next`, `core.screen.back` | `recipe.step`                | The same, while a recipe is open. Otherwise the request goes on to what plays here                                              |
| "Go to step three", "start the recipe again"                 | `core.recipe.go`                       | `recipe.step`                | The same, for a step by its number                                                                                              |
| "Read that step again", "what do I do now?", "start cooking" | `core.recipe.read`                     | `recipe.read`, `recipe.step` | The step on screen, or the first one when nobody cooks from the recipe yet. "Say that again" repeats the assistant's last reply |
| "Read me the ingredients", "… for this step"                 | `core.recipe.ingredients`              | `recipe.read`                | Of the open recipe, scaled as it is on screen. If another is named, passed on                                                   |
| "How much butter do I need?"                                 | `core.recipe.amount`                   | `recipe.read`                | The same, for one ingredient. Used in several parts of the recipe, it is read for each                                          |

"Open the lasagne" and "what's for dinner?" may be for the home. Seneschal asks the panel for these only when
Home Assistant and its own skills do not understand them.

##### Finding a recipe

- **By name,** a recipe is the one called just that, else every one with all the words in its name: "pie" is
  each of the pies. One and several of a thing are the same, and "lasagna" finds the lasagne.
- **A search** also looks in the description, the tags and categories, and what goes into the dish. Those with the
  words in their names come first ([how Mealie is asked](mealie.md#searching)).
- **Mealie has 2.5 seconds** for a search. After that the app opens all the same, the assistant says that it is
  still looking, and what is found appears when it is there.
- **Back,** by touch, leads from a recipe to the list it was chosen from.
- **A recipe that somebody was in the middle of** comes back at its step and with its ticks when it is opened
  again within 3 hours, also when another one was opened in between.

#### Lists and searching

| Someone says                                                             | Seneschal asks for | Command                                | Notes                                                                                                      |
| ------------------------------------------------------------------------ | ------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| "Show me the shopping list", "what's on the shopping list?"              | `core.list.open`   | `widget.open` with `list`              | The Lists app on that list. The second only when neither Home Assistant nor a skill reads the list out     |
| "Look for bike repairs on YouTube"                                       | `core.search`      | `widget.open` with `search`            | [YouTube's own results page](#searching-youtube), in the YouTube app of [the person who asked](#who-asked) |
| "Search the music for Abba"                                              | `core.search`      | `widget.open` with `search`            | The Music app, with [what is found](#searching-music-and-books) in Music Assistant                         |
| "Search the audiobooks for Emma", "do we have any books by Jane Austen?" | `core.search`      | `widget.open` with `search`            | The same in the Listen app of [the person who asked](#who-asked)                                           |
| "Search for Emma"                                                        | `core.search`      | `widget.open` with `search`            | The app that someone looks at. If it cannot tell which that is, it asks                                    |
| "Play the second one", "play the Halfords one"                           | `core.item.open`   | `results.open`                         | Of the results on screen: plays a YouTube video, opens anything else                                       |
| "Play a video about punctures"                                           | `core.search.play` | `widget.open` with `search` and `play` | Searches, then plays [the first video](#searching-youtube). The reply names it                             |

A search shows results and plays nothing unless asked to. "The second one" counts as they are on the screen, from
the top.

##### Which app is searched

- **The one that was named.** Several may go by one name, as "YouTube" does for Sam's and Alex's: then it is that of
  [the person who asked](#who-asked), or else [the one last used](#names-that-several-apps-share).
- **Without a name, one that has what they ask for:** a video in YouTube, books and podcasts in Listen, or in Music
  where there is no Listen. Of several such apps, one is chosen in the same way.
- **Without either, the app last touched or opened,** of those that are open and can be searched, or the only one on
  the panel. When none of this tells, the assistant asks, and reads out all the places, because nothing is on the
  screen yet.
- **When no app here finds such things,** the request is passed on. If nobody else knows either, the assistant says
  that there is nowhere to look for them.

##### Searching music and books

- **The app opens at once** on the words and searches, as it does by touch. The assistant hears whether there is
  anything, and says so. After 2.5 seconds it says that it is still looking.
- **With nothing found,** the app shows that, and the request goes no further, since nothing else searches these
  libraries. A search of the recipes opens nothing then and goes on: one of Seneschal's skills may know the dish.
- **People do not say things as a library writes them:** "HG Wells", "Emma by Jane Austen", "Dancing Queen by Abba".
  [Music Assistant](music-assistant.md#searching) and [Audiobookshelf](audiobookshelf.md#searching) are asked so
  that these are found, by touch as well.

##### Searching YouTube

- **YouTube's own results page opens,** and its results are read from it as a screen reader would
  ([ADR-050](../adr/ADR-050-reading-web-app-results.md)). After 2.5 seconds the assistant says that it is still
  looking.
- **"The second one"** is the second title from the top, Shorts included. What a row keeps out of sight at its side
  is not counted, since nobody sees it. A part of a title is enough: "play the Halfords one".
- **"Play a video about punctures"** plays the first one found that is not a Short, or a Short when there is
  nothing else. After 3.5 seconds the assistant says that it is still looking, and what is found within 15 seconds
  still plays.
- **What someone chooses plays as if they had touched it.** Whatever else was playing stops, the hub is no longer
  muted, and what comes next is up to YouTube: a mix or a playlist goes on. "Stop" and "pause" are about it
  from the moment they chose it.
- **When the page cannot be read,** the results are still on the screen, and the assistant asks people to choose
  there.
- **YouTube may ask about cookies** the first time. Its question covers the page until someone answers it by touch,
  once for each YouTube app, and a video stops behind it. Voice answers no questions of a web page.
- **YouTube Kids is left out** until it is known whether its site can be opened on a search, and that a parent's
  choice to turn search off holds.

**Seneschal has words for more** than this: cameras, scrolling, turning pages, and switching the screen on
and off. The panel leaves them out until each is approved for voice ([future work](#future-work)).
Settings, the layout editor, deleting anything, typing into web apps and home controls stay closed.
Seneschal already controls the home through Home Assistant.

### Who answers what

**Seneschal** understands people and speaks: what was meant, who asked, the character's words,
repeating what it said, and anything that needs no screen or concerns another room. **Skyhold**
answers for its own screen and sound, and for what only it knows, such as the step a recipe is at.
Neither copies the other: where Seneschal has a skill, Skyhold adds only the panel's part.

| About                | Seneschal's own skill                                                                                                            | Skyhold's part                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Recipes              | `core.skill.mealie`: what is for dinner, planning, "do we have a recipe for…", ingredients of a recipe that is **not on screen** | Everything about a recipe **on screen**: opening, searching, steps                                    |
| Shopping             | Home Assistant and `core.skill.mealie`: adding to a list                                                                         | Opening a list                                                                                        |
| Music                | `core.skill.music_assistant`: playing, queueing, moving between rooms, "carry on with my book"                                   | Opening the Music app on a search, and pausing, skipping, muting and carrying on with what plays here |
| Audiobookshelf       | A skill is planned: finding books, progress, carrying on. Until then, only books played through `core.skill.music_assistant`     | Opening the Listen app on a search, and later [playing on the hub what the skill found](#future-work) |
| YouTube              | None                                                                                                                             | Opening YouTube on a search, and playing from it                                                      |
| Timers               | Home Assistant and `core.skill.timers`: setting, stopping, other rooms                                                           | Showing and ringing them, and starting one the panel offers                                           |
| Alarms and reminders | `core.skill.reminders`: keeping, ringing and saying them                                                                         | [Showing and changing them](#alarms-and-reminders)                                                    |
| Volume               | Home Assistant: speakers in the room                                                                                             | The hub's media, while the hub is what plays                                                          |

`core.skill.mealie` says itself that opening a recipe belongs to the display, and reads and searches
through Home Assistant. The plugin does not talk to it: both end at the same Mealie, and use the
same reply types, so the assistant sounds the same either way.

### Who asked

Some apps belong to one person: their YouTube, their audiobooks. Seneschal can often tell who is
speaking, by their voice or because they said so.

- The administrator says [which apps are whose](#configuration), on the plugin's page, choosing from the people
  Seneschal knows. A new name for a person changes nothing.
- "Open YouTube" and "search YouTube" then open the app of the person who asked, and so does "find a book by Jane
  Austen" when several people have their books here. An app that is named, "Sam's YouTube", always wins.
- When Seneschal does not know, or the person has no app of their own, it is the one last used.
- "Close YouTube" is about what is on the screen, so it closes the one last used, whoever says it.
- This only chooses between apps that voice may open anyway. A voice proves nothing, so it never
  opens or allows anything more.
- Seneschal tells the panel who asked only for these commands, and only if its administrator turned that on: **Tell
  this display who asked**, on its **Display clients** page. Until then the plugin's page offers no people to choose
  from, and says why. The panel never writes who asked to its log.

### On the panel

- **Who is answering.** The **Assistant** element shows the character, and whether they are listening,
  thinking or speaking. It follows the panel's own satellite, and any other in the room that has no display
  of its own. The ambient layout has it beside the clock and the weather.
- **What was heard, and what is said,** beside the character, on a card that can be read from across the room.
  The card is there as soon as the character listens, so that people see they were heard. The words heard
  appear at once, and the reply before it is spoken. A long reply moves along with the voice. Both go a few
  seconds after it ends, and are never kept. When nothing is said because the words were not meant for the
  assistant, they go at once.
- **Where the card is.** Over the element and whatever stands beside it only to be read, such as the clock. In a
  layout without the element, over the strip at the top. In the dock, where neither has the room, as above an
  expanded app.
- **A light along the dock,** in the character's colour, shows on every screen that they listen, think or speak.
- **The hub plays more quietly** while they listen or speak (design 4.5), so that people are heard over music
  and over an alarm.
- Apps open and close as if touched, following the usual placement rules. One opened by voice never
  takes the place of an app that someone is using: it opens beside it, in the shared zone. When both
  zones are in use, the assistant says so. An app that is open already stays where it is.
- **Opening an app wakes a sleeping display.** So do starting a timer and moving through a recipe.
- **Anything to be heard from the display's own speakers wakes it too,** because its sound goes when it is
  off: reading aloud, media, and a reply when the hub is the satellite. The display then wakes at the wake
  word, to be ready for the reply. With another output, or a satellite with its own speaker, these leave
  the display asleep.
- After waking the display, the usual idle times apply. A voice request does not otherwise count as
  someone being at the panel.

### Alarms and reminders

Seneschal keeps both in a Home Assistant calendar, rings the alarms and says the reminders
([its document](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/docs/modules/skill-reminders.md),
[ADR-051](../adr/ADR-051-alarms-and-reminders-from-the-assistant.md)).
The plugin passes on what each side has to tell:

| Seneschal says that                            | The panel                                                                                           |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A reminder is due where the panel is           | Shows [the notice](../skyhold.md#44-notifications), with a chime only if no satellite says it there |
| It was answered by voice or on another display | Takes the notice away                                                                               |
| Nobody answered it                             | Leaves the notice, which goes to the notification center when it times out                          |
| These are coming                               | Shows them in the **Reminders** app and element ([design 8.6](../skyhold.md#86-reminders))          |

| Somebody touches     | Seneschal                                                      |
| -------------------- | -------------------------------------------------------------- |
| **Done**             | Does not say it again, and takes it from the other displays    |
| **In 10 minutes**    | Says it again then                                             |
| Something in the app | Adds, changes or cancels it as by voice, or says why it cannot |

What is coming includes the requests for later, such as "turn the lights off at ten", with the character that will do
them. They can be changed and cancelled in the app, and only made by voice. Something of a kind that the plugin does not
know, from a newer Seneschal, is left out.

An alarm rings as a timer on the satellite's list, so the panel rings and stops it with nothing from here. The core
knows it for an alarm by its name and time, and offers to snooze it.

Seneschal's administrator can keep them off the panel, or let it only show them. The app then says that they are changed
by voice or on a phone. While Seneschal has no calendar for them, or keeps them off, the panel has no Reminders app and
nothing is reported as wrong. When only Seneschal's calendar cannot be reached, the plugin's health says so and what is
known stays, marked as out of date; the rest of voice works on.

### Calls

Not built. The decision is in [ADR-052](../adr/ADR-052-calls-on-the-panel.md); calls themselves are Seneschal's
([its document](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/docs/modules/skill-calls.md), stage 2) and
come first. The satellite in the room is the phone. The plugin passes on:

| Seneschal says that                      | The panel                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| These can be called from here            | Shows them in the **Phone** app: rooms first, then people, by name                          |
| Someone calls the satellite in this room | Shows who, over whatever is open, with **Answer** and **Decline**, and turns the display on |
| A call from here rings or connects       | Shows the bar: with whom, and since when                                                    |
| A microphone or speaker is muted         | Shows that on the bar, whoever did it                                                       |
| The call ended                           | Takes the bar away, and says why if it did not come about: busy, no answer, declined        |
| Nobody answered a call to this room      | Puts it in the notification center, with **Call back** where they can be called             |

| Somebody touches                    | Command                         | Seneschal                                             |
| ----------------------------------- | ------------------------------- | ----------------------------------------------------- |
| A name in the app, or **Call back** | `calls.start`                   | Calls them from the satellite in this room            |
| **Answer**, **Decline**             | `calls.answer`, `calls.decline` | Does so at that satellite                             |
| **Hang up**                         | `calls.end`                     | Ends the call for both sides                          |
| **Mute microphone** or **speaker**  | `calls.mute`                    | Mutes the satellite, or offers no button if it cannot |

- With several satellites in the room, the panel's own is the phone, or the one that rings.
- The plugin gets names and whether each is a room or a person, never a number or address. A name is in no log.
- What Seneschal does not let the panel have, or cannot do now, is not shown: no satellite that can call, no
  exchange, or calls switched off for this panel. None of that is reported as wrong.
- The hub's own microphone is not a phone, so a room with only that has no Phone app.

## Configuration

One instance for each Seneschal server. Usually there is one.

Required:

- **Pairing code:** one line from Seneschal's **Display clients** page, which shows it once when the panel is
  paired. It is taken apart when it is pasted, and one with a part missing is refused then. The page then
  shows Seneschal's address (`url`) and the
  fingerprint of its certificate (`fingerprint`). The token (`token`, a credential) is stored encrypted
  (ADR-014) and never logged. A hub set up by files alone takes the same three
  ([config.example.jsonc](../../apps/shell/deploy/config.example.jsonc)): a code is `seneschal:` and then
  JSON in base64url.

Optional:

- **Whose apps** (`people`): the personal apps of [each person](#who-asked). Each entry is one app (`app`) and the
  person it belongs to (`person`), chosen by their names and kept by their ids. An app may belong to several people,
  and a person may have several. The page asks Seneschal for its people (`lookup` with the kind `people`), so the panel
  must be paired and saved first. With no entries, nobody's apps are told apart.

There is no setting for the room or the satellite. The administrator says in Seneschal where the panel
is, when pairing it or later, and Seneschal tells the plugin.

**Show what was heard and said by voice** is one setting of the hub's, in the admin remote, on by default. It
covers every source: this plugin and [the hub's own satellite](#the-hubs-own-microphone). While it is off, the
plugin does not ask for the words, so Seneschal sends none. Who is answering is shown all the same.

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
2. Send `hello` with the API versions, the hub's instance id, the namespace `skyhold`, and what the hub can
   do: `display`, `avatar` and `media`, `captions` while the words may be shown, and `ends_listening` while the
   hub has a satellite of its own. When that changes, the plugin connects again. What people call the panel is not
   sent: the administrator says it in Seneschal when pairing.
3. Declare the commands that are open to voice and granted, by Seneschal's names for them. Then send the
   lists, what is not available now, and any open timer offers.
4. Keep those current as the panel changes, grouped so that Seneschal's limit of 10 updates a second
   is never reached. The commands themselves stay the same: only what is available, the lists and the
   offers change, because a change of commands makes Seneschal compile its sentences again.

The SDK's `connectSecure` does this for any plugin whose service has a certificate of its own. The
fingerprint takes the place of the usual check of who signed the certificate, so it must match before
anything is sent, the request for the WebSocket included. The characters' pictures come from the same address
in the same way, when the panel shows them. So does the list of people for the plugin's page: that is asked for by a
short-lived copy of the plugin (ADR-031), which cannot connect while the panel is, since a pairing has one connection.

### Names

| List         | What is in it                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `app`        | Every app in **Apps**, by its name on screen. Skyhold's own apps also have other names that people use, such as "audiobooks" and "podcasts" for Listen, and their English ones, since Seneschal understands only English so far. [Several apps may share a name](#names-that-several-apps-share) |
| `search_app` | The apps that can be searched: Recipes, Music, Listen and YouTube, each with the same names                                                                                                                                                                                                      |
| `list`       | The lists in the Lists app                                                                                                                                                                                                                                                                       |
| `recipe`     | Any words: Skyhold looks recipes up in Mealie itself                                                                                                                                                                                                                                             |
| `item`       | What is on screen to choose from, by name, in the order shown. Empty when there is nothing to choose from                                                                                                                                                                                        |

#### Names that several apps share

"Sam's YouTube" and "Alex's YouTube" are both also "YouTube", and two Listen apps are both "the audiobooks". Such a
name is for the app of [the person who asked](#who-asked), or else for the one last used, also when it was closed since.
A children's app, such as a second Listen for the children's library, is only meant when it is open, when it is named,
when it is that person's, or when there is no other. A name that one app has on the screen is only that one's.

The Audiobookshelf plugin adds an app for the household, "Audiobooks" or "Sam's books", beside Skyhold's own Listen. With one
Audiobookshelf account, both show the same. "The podcasts" is then the household's own app, since that is the one
they gave a name. Listen still opens by its own name, and neither is asked about as if they were two places.

### Carrying out a request

The plugin turns `command.invoke` into a Skyhold command request on the `voice` channel. The core
checks the arguments, the exposure and the grant, exactly as for any other channel. Seneschal's own
view of what is available is never relied on. An answer is due within 5 seconds, so a [slow
search](#finding-a-recipe) opens the app first and says so.

| What happened                                                     | Answer                                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| It was done                                                       | `done`, with the [type](#replies) and its facts                                                                                                                                                                    |
| The hub has nothing to do with it now, or not with what was named | `passed`: "pause" with nothing playing, "next" with no recipe open, a recipe that Mealie does not have, a search that no app here can make. Seneschal tries its other skills and Home Assistant                    |
| Several things fit                                                | `ask`, naming up to ten, and whether they are on the screen: if not, all are read out. The assistant asks, and sends the request again with the one chosen                                                         |
| The panel says no, or something it needs is missing               | `refused`, with the type: someone is using the screen, no such step, nothing after this song, nothing found in the app that opened for it, Mealie does not answer for the open recipe. The request goes no further |

### Replies

Seneschal's characters each word a reply in their own way. They have words for everything in the tables
[above](#what-voice-can-do), so for those Skyhold names only the **type** and gives its **facts**.
[Seneschal's guide](https://github.com/Chris-McQuiggan/Seneschal/blob/dev/protocol/surface/README.md#replies)
lists every type and its facts.

| About     | Types                                                                                                                                                                                                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apps      | `core.app.opened`, `core.app.closed`, `core.app.none_open`, `core.app.not_open`, `core.app.unknown`, `core.list.opened`                                                                                                                                                                                                                                                               |
| Searching | `core.search.shown`, `core.search.running`, `core.search.nothing`, `core.search.where` (which app), `core.search.nowhere` (no app finds such things), `core.item.opened`, `core.video.playing`                                                                                                                                                                                        |
| Recipes   | `core.recipe.opened`, `core.recipe.unknown`, `core.recipe.none_open`, `core.recipe.another_open`, `core.recipe.step`, `core.recipe.first_step`, `core.recipe.last_step`, `core.recipe.no_such_step`, `core.recipe.no_steps`, `core.recipe.ingredients`, `core.recipe.no_ingredient`, `core.recipe.no_ingredients`, `core.meal.none`, `core.meal.no_recipe`                            |
| Sound     | `core.media.stopped`, `core.media.nothing_playing`, `core.media.nothing_paused`, `core.media.cannot_skip` (what plays has no next or previous that the hub can reach), `core.screen.no_more` (nothing to skip to), `core.volume.not_muted`, `core.sound.stopped` (a timer, which is gone), `core.sound.silenced` (an alert, which stays on the screen), `core.sound.nothing_sounding` |
| Timers    | `core.timer.started`                                                                                                                                                                                                                                                                                                                                                                  |
| The panel | `core.screen.in_use`, `core.screen.gone` (what was asked for was there a moment before), `core.screen.confirm` (someone must agree on the panel), `core.service.unreachable`                                                                                                                                                                                                          |

Pausing, carrying on, skipping, muting and the volume need no type: the character says what it says of a
speaker that did the same. Going to the main screen needs none either, since the panel shows it.

- **Skyhold's own types** begin with `skyhold.`, as Seneschal's begin with `core.`. They carry the whole
  reply as text from the plugin's locale files, `en-GB` and `de-DE` (ADR-043), and every character says it
  within its general line: "Kitchen display declines, I'm afraid: …". These are the types so far:

  | Type                  | When                                                                         |
  | --------------------- | ---------------------------------------------------------------------------- |
  | `skyhold.failed`      | Something went wrong on the hub                                              |
  | `skyhold.not_allowed` | A grant was taken away a moment before                                       |
  | `skyhold.choose`      | A page shows what it found and the hub cannot read it: it is chosen by touch |

- A recipe's steps and ingredients are facts, to be read exactly. A character may add words around
  them and must not reword a quantity, a time or a temperature. The panel sends them as it shows them, and
  Seneschal says amounts in full: "1½ tbsp" as "one and a half tablespoons".
- A reply names what was found ("Opening vegetable lasagne"), so that a mishearing is obvious.

### What leaves the panel

Seneschal is told what it needs to understand a request and answer it, and no more.

| When                                                  | What                                                                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Always, kept current                                  | The names of the apps and lists, which of its commands can be used now, and the timers offered, each with its length and the name of its recipe |
| While there are recipes or results to choose from     | Their titles, in order, so that "the second one" works. YouTube's included                                                                      |
| Only in answer to a request                           | The answer: a step's text, the ingredients, what was found                                                                                      |
| When somebody touches a reminder or the Reminders app | What they answered, added, changed or cancelled                                                                                                 |

It is not told which app is open, calendar entries, what is on a list, photos, messages, or what is playing. Of
the open recipe it is told nothing until somebody asks, except for the timer that a step offers. A command added
later says here what it sends.

## What it needs of Skyhold

The phases that are built have what they need: grants checked on the `voice` channel, what the hub tells a voice
assistant and what it shows of one ([core contracts](../../packages/core/README.md#voice-assistants)), a volume
that can be raised and lowered, skipping and muting whatever plays, playing more quietly while someone is heard
or answered, going through the open recipe, choosing from what is listed, timers on the list of the panel's
satellite, a connection that pins a certificate and sends a token, and a settings form that chooses an app or a
person by name.

## What it needs of Seneschal

Its `dev` branch has all that the phases below need, from the words for what any display may do to who asked,
what was heard and said, listening for more after a reply, and alarms and reminders. A Seneschal from before those
refuses the panel's connection, so Seneschal is updated first.

One thing is missing: **words for a display's own timers,** with a length: "set a timer for ten minutes". Until it has
them, timers set by voice are Home Assistant's.

An LLM that words replies later cannot change a quantity or a time: Seneschal proposes to use its reply
only if every fact is in it as given ([#81](https://github.com/Chris-McQuiggan/Seneschal/pull/81)).

## Connection probe

**Test connection** connects with the unsaved settings, checks the certificate, sends `hello` and
disconnects.

| Result                                  | Meaning                                                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Connected                               | Paired. Shows Seneschal's version, and the room and satellite it has for the panel, or that it has not been told where the panel is |
| Not paired                              | There is no pairing code yet                                                                                                        |
| Another certificate                     | The fingerprint does not match. The token was not sent                                                                              |
| The pairing is no longer accepted       | The token was refused: it was revoked in Seneschal                                                                                  |
| Another version is needed               | Says which of the two has to be updated                                                                                             |
| In use already                          | This pairing is in use, usually by the running instance: fine                                                                       |
| Could not be reached, or did not answer | Nothing answers at that address. The hub needs a way to Seneschal itself, not to a reverse proxy                                    |

## Failure behaviour

| State      | Examples                                                                         | Behaviour                                                                                          |
| ---------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `degraded` | Seneschal restarting or unreachable, or another connection with the same pairing | Reconnects by itself, waiting longer each time up to a minute. The panel works as usual by touch   |
| `down`     | Wrong certificate, token refused, version not supported                          | Stops trying until its settings change or someone chooses **Try again**. The admin remote says why |

A command whose app is not set up, such as recipes without Mealie, is not offered. The hub's own satellite
has its own state in the admin remote, which never affects the connection's.

## Phases

1. **Connection and apps** (built): the `voice` plugin kind with its grants, typed replies, the pinned
   connection; apps, media with skipping and muting, volume, and "stop" for alarms.
2. **Who is answering** (built): the `assistant.presence` capability; a glance element with the character's
   portrait and state, what was heard and what is said; lowering the hub's media and alarms while a satellite
   listens or speaks.
3. **The hub's own microphone** (built): [ADR-048](../adr/ADR-048-voice-satellite-on-the-hub.md), a change of its own
   that needs no plugin and may come first. It uses the same element.
4. **Recipes, lists and timers** (built): opening a recipe by name, searching for some and choosing
   from the list, cooking from the open one, the `list` argument, and accepting a timer. Timers set by voice are
   the panel's too ([ADR-049](../adr/ADR-049-one-timer-source.md)).
5. **Searching and people** (built): the `search` argument for Music, Listen and YouTube, choosing from the results,
   playing a video and going on to the next, and the app of the person who asked.
6. **The avatar:** a moving character in the same element. Seneschal has it as unscheduled work, so
   it waits for that, and for a test of how smoothly a Pi 5 can draw it.

7. **Alarms and reminders** (built): [the reminder that is due, and what is coming](#alarms-and-reminders).
8. **Calls:** [who is calling, and the Phone app](#calls). It waits for Seneschal's own calls.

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

The first phase:

- [x] The exposure table in design 4.1 has its voice commands, and its test enforces them
- [x] A request outside the grants or the exposure is refused, and neither is offered to Seneschal, with tests
- [x] A wrong certificate never receives the token, with a test
- [x] Every message sent and received is checked against Seneschal's schema in tests
- [x] Every reply has a type and its facts, and Skyhold's own have text in each language, with a test that
      finds one missing
- [x] With nothing playing, sounding or open, a request goes on to Seneschal's other skills, with tests
- [x] "Next" acts on whatever plays on the hub, and at the end of it on no speaker elsewhere, with tests
- [x] A mute shows on the panel, ends with a touch, and never silences an alarm, with tests
- [x] What is sent matches [What leaves the panel](#what-leaves-the-panel), with a test
- [x] Losing Seneschal changes nothing on the panel except its health item, with a test
- [ ] Checked on the hub with a real satellite
- [ ] "Stop" is heard and obeyed over a ringing timer at full volume

The second phase:

- [x] What was heard and said is shown and then gone, is in no log or saved state, and is neither shown nor
      sent while it is switched off, with tests
- [x] While a satellite listens, an alarm is lowered and never silent, and is back at its own volume before long
      whatever the assistant does, with tests
- [x] A picture is fetched only after the certificate was checked, with a test
- [x] With Seneschal gone, nothing is left standing as if someone still listened, with a test
- [ ] Checked on the hub: what is said can be read from across the room, and nothing jerks

The fourth phase:

- [x] A step and the ingredients are read as the panel shows them, scaled, with tests
- [x] A recipe is opened by what people call it, and asked about when several are called that, with tests
- [x] What is listed is opened only if it is still on the screen, with a test
- [x] A slow search opens the app and is said to go on, before Seneschal stops waiting, with tests
- [x] Only a person starts an offered timer, and the timer keeps the recipe for resuming, with tests
- [x] The panel finds its own satellite's list by itself, and forgets it when the panel is given to another room,
      with tests
- [ ] Checked on the hub: a timer set by voice is on the panel at once, and stopping it there or by voice ends the
      ringing in both places
- [ ] Checked on the hub: a whole recipe is cooked by voice, with the hands never on the panel

The fifth phase:

- [x] A search is made in the app that was named, else in the one that someone looks at, and asked about when
      neither tells, with tests
- [x] Nothing found, a library that does not answer and one that is slow are each said, and shown by the app, with
      tests
- [x] What is said is not in the log, with a test
- [x] A video is found on YouTube and played, by its name and by its place in the list, with tests
- [x] What a web app lists is read only while it is on the screen and voice may use it, and is gone with the page,
      with tests
- [x] The person who asked chooses only between apps voice may open, and is never logged, with tests
- [ ] Checked on the hub: an album, a book and a video are found and opened by voice

The seventh phase:

- [x] A reminder that is due shows once, chimes only where nothing says it, and goes when it is answered anywhere, with
      tests
- [x] One that nobody answered is in the notification center and counted, with a test
- [x] What is coming is the same after a change on the panel, by voice and in the calendar, tried with a real Seneschal
- [x] A request for later shows with who will do it, and can be changed and cancelled, with tests
- [x] With Seneschal away, the list stays and is marked out of date, and nothing can be changed, with a test
- [ ] Checked on the hub: a reminder is seen from across the room, and set for tomorrow with a few touches

The eighth phase:

- [ ] A call shows over whatever is open, and is answered, declined and ended by touch, with tests
- [ ] A call that ended by voice, by the button or on the other side leaves the panel at once, with a test
- [ ] What plays pauses for a call and goes on afterwards only if the call paused it, and an alarm still rings, with tests
- [ ] A satellite that cannot be muted has no mute button, and one that cannot call has no Phone app, with tests
- [ ] No name is in a log or in saved state other than the notification center's, and no number reaches the panel, with
      tests
- [ ] A missed call is in the notification center after a restart and after weeks away, and goes after the time that was
      chosen, with tests
- [ ] With Seneschal away during a call, the bar says how to end it, with a test
- [ ] Checked on the hub: two rooms talk, and the media is quiet before the first word

The later ones:

- [ ] With the display's speakers as the output, a reply after the display slept is heard in full
- [ ] With the hub as its own satellite, a wait that nobody uses ends in time, and nobody who is speaking is
      cut off
