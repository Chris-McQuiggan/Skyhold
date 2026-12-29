# Voice Qualification Checklist

Checks of the [Seneschal plugin](../plugins/seneschal.md) on the hub, with someone speaking to a real
satellite. No release waits for them (design 12).

- Tick a check when you see and hear what it says you should.
- If you do not, leave it unticked and add a row to [Problems found](#problems-found) with its id.

## What you need

- Seneschal beside a Home Assistant whose voice assistant works from a satellite in the panel's room.
- The hub with a web app such as YouTube, something to play music from, and a doorbell.
- A speaker in the room that Home Assistant controls, besides the hub.
- A second person, for V2.3 and V4.2.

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

## 5. A day of use

- [ ] **V5.1** After a day, **Health** has been good throughout, and the log names nothing that anyone said.
- [ ] **V5.2** Note what people said that was not understood, or that did something else.

## Problems found

| Check | What happened | Where it is tracked |
| ----- | ------------- | ------------------- |
|       |               |                     |
