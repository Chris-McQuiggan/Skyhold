# Connecting services

Skyhold gets weather, calendars, photos, recipes, music and the rest from services you run
yourself. Each connection is a plugin **instance** with its own address and key, set up on the
[admin remote](admin-remote.md).

## How to connect a service

1. **Create an account for the hub** in that service, with only the access it needs (see each
   service below), and create a key or token for it.
2. On the admin remote, open **Configuration** and choose **Add an instance**. Pick the plugin,
   and give the instance a short id, such as `ha` or `photos`.
3. Open the instance's **Connection and keys**. Enter the service's address and the key, or paste its
   pairing code if the service gives one, then
   press **Test connection**. It tries the address and key without saving anything, and says
   whether it connected, the key was refused, the certificate is not trusted or the service could
   not be reached.
4. Some services ask to do things on the hub, such as showing the doorbell or opening an app by voice.
   They are listed under **Network and permissions**, and the hub allows only what you tick.
5. Adjust the instance's **Settings** if you want to, then press **Save changes**.

The instance starts at once. If something is wrong, it shows under **Health** on the admin remote
and under **Settings › Status** on the panel, with the reason.

The panel hides apps that have no working service behind them, so new apps appear in the dock
and **Apps** once their service is connected. The admin remote's **Apps** page chooses which
service each app uses, and can add more apps, for example a second Photos app showing another
person's library.

## Use an account for the hub, not your own

Everything the hub's account can see can appear on a screen in a shared room, and anyone in the
room can use it. For each service, create a separate account for the hub, give it only what it
needs, and share with it only what the household should see. Each service's section below says
how.

## The services

### Home Assistant

Weather, calendars, lights by room, presence, travel times, the doorbell with its camera, other
cameras, to-do lists, and the timers that people set by voice.

- **Key:** a long-lived access token, created in Home Assistant under your profile › Security ›
  Long-lived access tokens, while signed in as the hub's user.
- **Settings:** choose the weather entity, the calendars, the presence sensors (such as a motion
  sensor in the room), the to-do lists, the cameras and the doorbell. Lights, switches and media
  players are offered by default; you can include or exclude entities.
- **Doorbell:** for the doorbell to interrupt the screen, also tick its permission in the
  instance's **Network and permissions**.
- **Timers set by voice:** from version 2026.12, each voice satellite has a list of timers in Home Assistant,
  and the panel can share it. With [Seneschal](#voice-with-seneschal) it does so by itself. With another voice
  assistant, choose the satellite's list on the admin remote's **Panel** page, under **Where timers are kept**.
- Locks, alarm panels and covers are not shown on the panel yet.

[Home Assistant plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/home-assistant.md)

### Mealie

Recipes to cook from step by step, with each step's ingredients and its timers offered as you go;
the meal plan; and shopping lists.

- **Key:** an API token, created while signed in as the hub's Mealie user, under the user
  profile's API tokens page. Mealie 3.31.0 or later is needed.
- **Account:** a dedicated user in the family's household, with none of the extra permissions
  (admin, invite, manage, organise). Mealie tokens cannot be made read-only, so the hub's user
  should be able to do as little as possible.
- People who want to edit recipes sign in to the Mealie app on the panel as themselves.

[Mealie plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/mealie.md)

### Immich

The family photo slideshow on the home screen, and a Photos app to browse albums, people and
places.

- **Key:** an API key, created in Immich under Account Settings › API Keys, with only the read
  permissions the plugin lists.
- **Account:** a dedicated Immich user, with family members sharing with it only the albums that
  may appear on the screen. This keeps private photos off it.
- **Videos:** set Immich's video transcoding to H.264, because the hub may not play the HEVC
  videos phones record.

[Immich plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/immich.md)

### Music Assistant

Music on the hub and on the house's speakers, with Now playing on the home screen.

- **Key:** a long-lived token, created in Music Assistant under Settings › Profile. Tokens
  expire; the hub warns you 30 days before.
- **Account:** a dedicated user with the User role (never Admin), limited with Music Assistant's
  player filter to the speakers the hub should control.
- **Settings:** choose the **Room player**, the speaker in the hub's room, so Now playing follows
  it.

[Music Assistant plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/music-assistant.md)

### Audiobookshelf

Each person's audiobooks and podcasts, carrying on from where they stopped on their phone.

- **One instance per person**, each with that person's own API key, created by an Audiobookshelf
  admin under Settings › Users › API Keys. Never use a key for an admin user. Audiobookshelf
  2.37.1 or later is needed.
- Each instance becomes its own app, named after the person, such as "Sam's books".
- Children use their own restricted Audiobookshelf users.

[Audiobookshelf plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/audiobookshelf.md)

### YouTube and YouTube Kids

Video, with an app for each adult's account and one for the children.

- **No key:** add an instance for each account, choosing YouTube or YouTube Kids. Each person
  signs in inside the app on the panel, and stays signed in to that app only.
- To sign an app out, use **Sign out and clear site data** in its **Connection and keys**.
- **Before anyone asks for videos [by voice](using.md#by-voice),** open the app once on the panel and sign in, or
  answer YouTube's question about cookies. YouTube Kids cannot be searched by voice.

[YouTube plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/youtube.md)

### UK Transit (TfL and National Rail)

Line status and live departures on the home screen's Commute element.

- **Keys:** a free key from the [TfL API portal](https://api-portal.tfl.gov.uk/); and, for
  National Rail, keys for each product from the [Rail Data Marketplace](https://raildata.org.uk/).
  All are optional: the parts without a key stay off.
- **Settings:** search for stations and lines by name in the instance's settings form.

[UK Transit plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/uk-transit.md)

### Casting to the hub (DLNA)

The hub announces itself on the network as a media renderer, so Home Assistant, Music Assistant
and phone apps that cast to DLNA or UPnP devices can send it music, video and pictures.

- **No key, and nothing to set up:** it works with its defaults on a home network.
- Only devices on the hub's own network can cast to it, unless you add other ranges.
- The loudest a sender can set is capped on the admin remote's Sound settings.

[DLNA plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/dlna.md)

### Voice, with Seneschal

Ask the panel for things out loud: "open the calendar", "pause", "turn it up", or "stop" to a timer that
rings. [What you can say](using.md#by-voice) has the rest.

[Seneschal](https://github.com/Chris-McQuiggan/Seneschal) is a voice assistant that you run yourself, with
Home Assistant and a voice satellite in the room. It has no release yet, so this is for people who are happy
to run a development version.

- **No key to create:** in Seneschal, open **Display clients**, say what people will call this panel
  ("Kitchen display") and which satellite or room it is with, and choose **Pair**. It shows a pairing code
  once. Paste that into the instance's **Pairing code** and press **Test connection**, which also says in which
  room Seneschal has the panel.
- **What voice may do:** under **Network and permissions**, tick what people may ask for, or press **Allow all
  of these**. It counts for everyone a satellite hears: visitors, children and a television too. Settings,
  and anything behind the settings PIN, cannot be reached by voice. After an update, look here again: anything
  new stays off until you tick it.
- **Whose apps:** if several people have a YouTube or books of their own here, "open YouTube" can open that of the
  person who asks. In Seneschal, add them under **People**, and turn on **Tell this display who asked** for this panel
  under **Display clients**. Then say here, under **Settings › Whose apps**, which app belongs to whom. Seneschal knows
  people by their voice or because they say their name, and can be wrong, so this only chooses between apps that
  anyone may open.
- **Timers:** those that people set by voice are on the panel too, and can be changed and stopped in both places.
  This needs the [Home Assistant](#home-assistant) plugin on the hub, and the panel's satellite chosen in Seneschal
  under **Display clients**, not only its room. The admin remote's **Panel** page says where timers are kept and
  why, and can keep the panel's own apart instead.
- **Alarms and reminders:** Seneschal keeps them in a Home Assistant calendar that you choose there. The panel then
  has a **Reminders** app, which also shows what Seneschal was asked to do later, and shows each reminder when it is due. What they say can be read by everyone who passes the
  panel. Under **Display clients**, Seneschal can keep them off this panel, or let it only show them. Do
  not choose that calendar in the Home Assistant plugin too, or the panel's Calendar shows them all again.
- **What Seneschal is told:** the names of the panel's apps and lists, the recipes, songs, books or videos you are
  choosing from, the timers that a recipe offers, and whether something plays, is paused or rings. It gets a step
  or the ingredients only when someone asks for them. It is not told what plays, or what is on a list.
- **What the panel shows:** who is answering, what was heard and what is said. The words go a few seconds after
  the answer and are never kept. To leave them out, turn off **Show what was heard and said by voice** under
  **Configuration › Display settings**.
- **The Assistant element:** the home screen has it at the top, beside the weather. If you changed your home screen
  before, add it yourself under **Settings › Display › Edit layout** on the panel. Without it, the dock shows who is
  answering.

- **A satellite:** any that works with Home Assistant, or [the hub itself](#the-hub-as-a-voice-satellite).

[Seneschal plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/seneschal.md)

### The hub as a voice satellite

With a microphone, the hub can be the voice satellite in its room. It works with any assistant in Home
Assistant, its own included, and needs no plugin.

1. Plug a USB microphone into the hub. A conference speakerphone hears best from across a kitchen.
2. On the admin remote's **Voice satellite** page, type a name for it, such as "Kitchen", and press
   **Install**. That takes a few minutes. It fetches
   [Linux Voice Assistant](https://github.com/OHF-Voice/linux-voice-assistant), by the makers of Home Assistant.
3. In Home Assistant, open **Settings › Devices & services**. It has found the satellite: add it. When it asks for
   a key, press **Show the key for Home Assistant** on the admin remote and copy it from there.
4. Choose there which assistant and wake word it uses, and the room it is in.
5. With Seneschal, choose this satellite for the panel under **Display clients**.

- **What it hears:** it listens for its wake word all the time, on the hub itself. Sound goes to Home
  Assistant only after the wake word or a touch, and for a few seconds after a reply that you can go on from.
  Anyone can switch the microphone off on the panel, and it then stays off until someone switches it on.
- **What it can reach:** it runs as a user of its own, and cannot read the hub's files or keys.
- **Echo:** the hub takes what it plays out of what it hears. Turn that off for a microphone that does so
  itself, as most speakerphones do.
- **New releases:** the page has **Check now** and installs one when you ask. It says which release your version of
  Skyhold was tested with. If a new one does not start, the one before comes back.

### Jellyfin (experimental)

Films, TV, live TV and music from a Jellyfin server. It is off by default: turn on
**experimental features** in **Configuration** to use it.

[Jellyfin plugin details](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/plugins/jellyfin.md)

## Where keys are kept

Keys entered on the admin remote are kept in an encrypted store on the hub, and are never shown
again or written to logs. If the hub cannot encrypt them, it says so on the admin remote's
Overview and asks before storing them unencrypted.

You can instead put keys in `/etc/skyhold/secrets.env` on the hub, which only `root` can read but
which is not encrypted. A key in the encrypted store wins over one in that file. The
[deployment guide](https://github.com/Chris-McQuiggan/Skyhold/blob/master/apps/shell/deploy/README.md#production-configuration)
describes the files.

Next: [Using Skyhold](using.md).
