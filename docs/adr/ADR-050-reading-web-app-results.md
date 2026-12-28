# ADR-050: Reading What a Web App Lists

## Status

Accepted

Date: 2026-12-28

## Context

By voice, "search YouTube for bike repairs" is useful only if "play the second one" works next. YouTube is
a web app, and the hub does not know what its page shows. The hub may read what plays there, and pause,
play and seek it, but nothing else (ADR-022).

Browsers describe each page for screen readers: its headings and links, by name, in order. That
description follows what a person would be told, not how the page is built, so it changes far less than
the page does.

A trial read YouTube's results this way in the browser Skyhold ships. It gave each video once, in the
order shown, with its title and length, in about 50 ms on a development machine. Opening the second
one worked. With the hub's rule that nothing plays by itself, the video waited until it was told to play,
and then played. The trial was signed out, with no advertisements among the results.

People also ask for the next one. YouTube has
[a key of its own](https://support.google.com/youtube/answer/7631406) for that: the next video of a
playlist, or else the one it suggests. A second trial pressed that key. It went on to a suggested video,
which then played, and going back a page returned to the one before.

## Decision

- **The hub may read the list a web app shows,** through the browser's description for screen readers:
  the name and address of each item, in order. It reads nothing else from the page.
- **Only for an app that says how.** Its declaration gives the address of a search and what an item's
  address looks like. An item with any other address is ignored, which also leaves out most
  advertisements. YouTube is the first. YouTube Kids is not included.
- **Only while its results are on screen,** and only while a channel that can use them is on, such as a
  voice plugin. The list is kept in memory and forgotten when the page changes.
- **Titles are untrusted text,** checked and shortened as a plugin's data is (ADR-041). They are only ever
  names to choose from.
- **Opening an item goes to its address** in the same app, within the bounds the app already has (ADR-010).
- **A spoken request counts as a person pressing play.** The hub then plays that video, and only that
  one. The rule of one source with sound at a time still applies (ADR-022).
- **When the list cannot be read,** the results are still shown and the reply says to choose on the
  screen.
- **"Next" presses the page's own key for it,** when the app's declaration names one. The hub presses no
  other key by itself, and this one only when asked and while that app is what plays. "Previous" goes
  back to the item before, if the app has just come from one. An app that names no key cannot be skipped.

## Consequences

### Benefits

- Results can be chosen by number or name, without anyone touching the panel.
- Another web app can join by declaring two address patterns, with no code for its page.
- No account, key or quota with the service.
- "Next" means the same for a video as for a song.

### Costs

- What people search for on YouTube, and the titles found, reach the voice assistant.
- A site that describes itself badly to screen readers cannot be read well.
- "Next" on YouTube plays what YouTube suggests, which nobody in the room chose.
- Describing a page takes some work from the browser, which must be measured on a Raspberry Pi 5.

## Alternatives Considered

### Finding the titles in the page's own structure

Also worked in the trial, but it depends on names inside YouTube's page, and gave wrong titles until it was
adjusted.

### YouTube's official search service

Reliable and documented, but needs a key from Google for each household, has a daily limit, and would not
show the results that the person sees when signed in.

### A YouTube app of Skyhold's own

Full control, for far more work, and playing still needs YouTube's page.
