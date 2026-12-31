# Voice Qualification Checklist

Checks of the [Seneschal plugin](../plugins/seneschal.md) on the hub, with someone speaking to a real
satellite. No release waits for them (design 12).

- Tick a check when you see and hear what it says you should.
- If you do not, leave it unticked and add a row to [Problems found](#problems-found) with its id.

## What you need

- Seneschal beside a Home Assistant whose voice assistant works from a satellite in the panel's room.
- The hub with YouTube, signed in, something to play music from, and a doorbell. Two YouTube apps for V7.11.
- Mealie with a dozen recipes or more, of which some have words in common ("pie") and one has times in its steps.
  Something is planned for today's dinner.
- Music Assistant with some music, and Audiobookshelf with several books, of which two or more are by one author.
- A speaker in the room that Home Assistant controls, besides the hub.
- A second person, for V2.3 and V4.2.
- A second satellite in another room, for V8.8.

| Item                              | Value |
| --------------------------------- | ----- |
| Dates                             |       |
| Skyhold version and commit        |       |
| Seneschal version and commit      |       |
| Home Assistant version            |       |
| Satellite, and where it stands    |       |
| Speech-to-text and text-to-speech |       |

## 1. Pairing

- [ ] **V1.1** In Seneschal, pair a display client with the room's satellite. On the admin remote, add a
      `seneschal` instance and paste the code: the address appears, and the code itself does not stay in
      its field.
- [ ] **V1.2** **Test connection** names the room and the satellite.
- [ ] **V1.3** **Allow all of these**, turn the instance on and save. **Health** says that it works.
- [ ] **V1.4** Restart Seneschal. The instance's health says so, the panel works as usual by touch, and it is
      connected again within a minute.
- [ ] **V1.5** Take the pairing away in Seneschal. The panel's **Status** and **Health** say that it must be
      paired again. Pair it again.

## 2. Apps

- [ ] **V2.1** "Open the calendar": it opens within a second or so of the end of the sentence, and the
      assistant says so. "Close that" closes it.
- [ ] **V2.2** With the display off, "open the calendar" wakes it.
- [ ] **V2.3** One person cooks from a recipe in the adult zone while another asks for the calendar. It opens
      below, and the recipe stays where it is.
- [ ] **V2.4** "Go back to the main screen" shows the ambient view. Asking for the app again brings it back
      where it was.
- [ ] **V2.5** An app that was renamed on the admin remote opens by its new name, and by its old one.

## 3. What plays

- [ ] **V3.1** With YouTube playing: "pause", then at once "carry on", "next video", "go back to the last one".
      The video does so within about a second each time.
- [ ] **V3.2** The same with music on the hub, and with a cast from a phone.
- [ ] **V3.3** "Turn it up", "turn it down a bit", "set the volume to 30 percent", "mute", "turn the sound back
      on": the Media volume and the mute on the panel follow. Alarms and Notifications stay as they were.
- [ ] **V3.4** With nothing playing on the hub and music on the room's speaker, "pause" and "turn it up" are for
      the speaker.
- [ ] **V3.5** With both playing, "pause" is for the hub.

## 4. What sounds

- [ ] **V4.1** A timer rings on the hub at full volume. The satellite hears the wake word over it, and "stop"
      ends it.
- [ ] **V4.2** Someone rings the doorbell: "be quiet" ends the chime, and the picture stays on the screen.
- [ ] **V4.3** With nothing sounding, "stop" stops what plays.

## 5. Who is answering

- [ ] **V5.1** Say the wake word from about 3 m away. Within half a second, the light along the dock and the
      card at the top say that the character listens. You can tell from there.
- [ ] **V5.2** Ask what the weather is like. What you said appears as you finish, and the answer before it is
      spoken. Both can be read from about 3 m, and go a few seconds after the answer.
- [ ] **V5.3** Ask for something long, such as the meals of the week. The words keep up with the voice, and move
      smoothly.
- [ ] **V5.4** Ask with a recipe open, with an app expanded, and with YouTube playing. The card covers neither what
      is being used nor its controls, and the video goes on.
- [ ] **V5.5** Ask another character something. Their picture, name and colour take the place of the first one's.
- [ ] **V5.6** With music on the hub at 70, say the wake word. The music drops at once and the request is
      understood. The music comes back gently after the answer. The same with YouTube.
- [ ] **V5.7** With a timer ringing at full volume, say the wake word and nothing more. The alarm drops, can still be
      heard from the next room, and is as loud as before within half a minute.
- [ ] **V5.8** Turn off **Show what was heard and said by voice**. The panel still shows who is answering, and
      no words. Turn it on again.
- [ ] **V5.9** Turn Seneschal off. The Assistant element says that it cannot be reached. Turn it on again.

## 6. Cooking

- [ ] **V6.1** "Open the pie recipe", or whatever several of yours have in common: they are on the screen, and you
      are asked which. "The second one" opens it. Then ask for one by its whole name: it opens at once.
- [ ] **V6.2** "What's for dinner?" opens what is planned for today, at the planned servings.
- [ ] **V6.3** "Start cooking", "next step", "go back a step", "go to step three". The panel follows as the assistant
      begins to read the step. Amounts and temperatures are said in full, such as "one and a half tablespoons".
- [ ] **V6.4** Change the servings on the panel, then ask "how much butter do I need?" for something in the
      recipe. You hear the amount that is on the screen.
- [ ] **V6.5** At a step with a time, "start the timer". It runs in the dock. When it rings, "stop" ends it, and
      the recipe is still at its step.
- [ ] **V6.6** With the display off in the middle of a recipe, "next step" wakes it on that step.
- [ ] **V6.7** "What can I make with …?", with something that you have. What is listed has it. Open one by name.
- [ ] **V6.8** "Show me the shopping list" opens the Lists app on it.
- [ ] **V6.9** Cook a whole recipe without touching the panel. Note what was misheard, and what you missed.

## 7. Searching

- [ ] **V7.1** "Search the music for …", with an artist you have. The Music app is open on it within a second or so of the
      end of the sentence, and what is found is there soon after. "Open the second one" opens what is second from the
      top.
- [ ] **V7.2** "Find books by …", with the author of several. The books are listed, and the author. Open one by its title.
- [ ] **V7.3** Ask for a song or a book together with who it is by, the way you would say it to a person.
- [ ] **V7.4** With the display showing the ambient view, "search for …" and a title. You are asked where to look. Name
      the place.
- [ ] **V7.5** Search for something that you do not have. The assistant says so, and the app shows it.
- [ ] **V7.6** With the display off, a search wakes it.
- [ ] **V7.7** "Search YouTube for …". The results are on the screen within a few seconds, and the assistant says so.
      "Play the second one" plays the one that is second from the top. Count Shorts too.
- [ ] **V7.8** With results on the screen, say a part of a title: "play the … one". That one plays.
- [ ] **V7.9** "Play a video about …". A video plays, and the assistant says which. Then "next video", "pause",
      "carry on" and "stop".
- [ ] **V7.10** With music playing on the hub, ask for a video. The music stops. Mute the hub, and ask for another. It
      is heard.
- [ ] **V7.11** With two YouTube apps, "search YouTube for …" opens the one last used, and "search Sam's YouTube
      for …" the one of that name. Kids TV never opens unless someone names it.
- [ ] **V7.12** Scroll through YouTube's results by touch while the plugin is on, and again with it turned off. Scrolling
      is as smooth both times.
- [ ] **V7.13** Give each of the two YouTube apps to a person under **Whose apps**, with **Tell this display who asked**
      on in Seneschal and both voices enrolled there. Each of them says "open YouTube", and gets their own. A third
      person gets the one last used. Note how often a voice was taken for the other's.

## 8. Timers

The hub has the Home Assistant plugin, and Seneschal knows the panel's satellite.

- [ ] **V8.1** On the admin remote's **Panel** page, **Where timers are kept** says that they are on the list of the
      panel's own satellite. Nobody had to choose that.
- [ ] **V8.2** "Set a timer for ten minutes": it is on the panel by the time that the assistant has answered.
- [ ] **V8.3** Pause it on the panel, give it another minute and let it go on. Ask "how long is left on the timer?"
      after each. The answer is what the panel shows.
- [ ] **V8.4** By voice, pause it, let it go on, add five minutes and cancel it. The panel follows each at once.
- [ ] **V8.5** Start a timer from a recipe's step by touch. "How long is left on the … timer?", with the whole name
      of the recipe, gives its time.
- [ ] **V8.6** Let a timer ring. Both the satellite and the panel do. Stop it on the panel, and the satellite is quiet.
      Let another ring and say "stop", and the panel is quiet. Note the kind of satellite, and whether its page in
      Home Assistant has a **Timer ringing** switch: without one, each is stopped by itself.
- [ ] **V8.7** With two timers running, restart Home Assistant. Both go on on the panel. Afterwards ask for the time
      left on each. It is right, and there is one of each. Then restart Skyhold with a timer running, which is there
      again with the right time.
- [ ] **V8.8** A timer that is set in another room is not on this panel.
- [ ] **V8.9** Choose **This hub** while a timer runs. It goes on. A timer that is set by voice is now only on the
      satellite. Choose **Automatic** again.

## 9. Alarms and reminders

Seneschal has a calendar for them, and its **Display clients** page lets the panel show and change them.

- [ ] **V9.1** "Remind me to take the bins out in two minutes", then let the display turn off. As the reminder is said,
      the display comes on with it, and it can be read from about 3 m. Tap **Done**. It is not said again.
- [ ] **V9.2** The same, and answer by voice: it goes from the panel. The same, and tap **In 10 minutes**: it is said
      again then.
- [ ] **V9.3** Leave one unanswered. It is in the notification centre, and counted on **Apps**.
- [ ] **V9.4** Turn the satellite off before one is due. The panel chimes for it, also when the display was off.
- [ ] **V9.5** In the **Reminders** app, set one for tomorrow. Note how many touches it took and what was in the way. Ask
      "what reminders do I have?" and look in the calendar on a phone: it is in both.
- [ ] **V9.6** Set an alarm for every weekday on the panel. Change only its next time, by voice. The panel shows both
      times right. Remove it on the phone, and it goes from the panel.
- [ ] **V9.7** Let an alarm ring. Both the panel and the satellite do. **Snooze** makes both quiet, and both ring again after ten minutes. **Stop** ends it.
- [ ] **V9.8** "Turn the kitchen lights off at ten in the evening." It is in the app with who will do it. Change its time
      there to a few minutes from now, and it happens then. Ask again, remove it in the app, and nothing happens.
- [ ] **V9.9** Turn Seneschal off. The app says how old its list is, and nothing can be changed. An alarm in its last
      minute rings all the same.

## 10. The hub's own microphone

The hub has a USB microphone and is [a voice satellite itself](../guide/services.md#the-hub-as-a-voice-satellite). It
needs no plugin: do V10.1 to V10.12 without Seneschal, with any assistant in Home Assistant. Note the microphone, and whether
it cancels echo itself.

- [ ] **V10.1** On the admin remote's **Voice satellite** page, install it. The panel works as usual meanwhile. Note how
      long it took. Home Assistant finds it, takes the key and is connected.
- [ ] **V10.2** Say the wake word from about 3 m, and ask something in the same breath. All of it is understood, and the answer
      comes from the hub's chosen output.
- [ ] **V10.3** Tap the assistant on the panel and ask without the wake word. Tap while it speaks: it stops at once.
- [ ] **V10.4** Switch the microphone off on the panel. The wake word does nothing. Restart Skyhold: it is still off. Switch
      it on again.
- [ ] **V10.5** With music on the hub at 70, then with a video, say the wake word from 3 m, ten times each. Note how often it was
      heard, with and without **Take what the hub plays out of what it hears**. It never wakes by its own voice.
- [ ] **V10.6** Let a timer ring at full volume, and say "stop" after the wake word. It ends. Only one ringing is heard.
- [ ] **V10.7** With the display off and its speakers as the output, ask something. The display wakes, and the answer is heard from
      its first word. Note what is missing.
- [ ] **V10.8** Change **Voice assistant** under **Settings › General › Sound output**. Only its voice gets louder or quieter.
- [ ] **V10.9** Unplug the microphone, and plug it in again. The page says so, and it hears you again within half a minute.
- [ ] **V10.10** Reboot the hub. The satellite is there again by itself, and Home Assistant is connected.
- [ ] **V10.11** On the hub, `systemd-analyze security skyhold-satellite` and `top` while it listens: note both. As the kiosk's
      user, `curl http://127.0.0.1:6055` is refused.
- [ ] **V10.12** Remove it. The panel is as before, and `id skyhold-satellite` finds nobody.
- [ ] **V10.13** With Seneschal and this satellite chosen for the panel, go on after an answer without the wake word. Say
      nothing: it stops listening after a few seconds, and at once while a video plays. When you speak slowly, it lets you finish.
- [ ] **V10.14** While music plays on the hub, ask for a timer without saying how long. The music stays low while it waits for
      your answer, and it understands the answer. Repeat with music muted for the assistant (admin remote, Configuration).
      Say nothing the next time: the music comes back after about ten seconds.

## 11. A day of use

- [ ] **V11.1** After a day, **Health** has been good throughout, and the log names nothing that anyone said.
- [ ] **V11.2** Note what people said that was not understood, or that did something else.

## Problems found

| Check | What happened | Where it is tracked |
| ----- | ------------- | ------------------- |
|       |               |                     |
