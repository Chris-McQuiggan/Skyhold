# What you need

## A touch screen

Skyhold is designed for a large touch screen on a wall, used standing up. It was built on a
55-inch 4K interactive panel hung in portrait in a kitchen, but it works with a display of any
size or shape, in portrait or landscape. It lays itself out for the shape of the screen, and for
how high the screen hangs, so that controls stay within reach of everyone who uses it.

- **Touch:** a multi-touch screen that Linux supports. Skyhold handles up to 16 touches at once.
  A pen also works, one at a time.
- **Sound:** the screen's own speakers, or speakers on the computer's headphone socket or HDMI.
  Timers and the doorbell need some sound output to be heard.
- **Connection:** HDMI or DisplayPort from the computer. A 4K screen over HDMI 1.4 runs at 30 Hz
  at most, which is fine for Skyhold.

## A computer

One computer drives one screen.

| Computer                | Operating system                                          | Status                                        |
| ----------------------- | --------------------------------------------------------- | --------------------------------------------- |
| An x86 PC or laptop     | Debian 13 (Trixie), minimal install, without a desktop    | The reference setup; checked on real hardware |
| Raspberry Pi 5          | Raspberry Pi OS Lite, 64-bit, based on Debian 13          | Supported, but not yet checked on hardware    |
| Raspberry Pi 4          | As for the Pi 5                                           | Not supported; may struggle at 4K             |
| Windows, macOS, desktop | Only for trying Skyhold out or developing it, not for use | Not supported as a hub                        |

8 GB of memory is comfortable. An old laptop works well: Skyhold keeps running with the lid shut
and never lets the machine sleep. Use a wired network connection if you can.

## Your network

- The hub must be on your home network. The admin remote and casting are only reachable from
  private (home network) addresses.
- Give the hub a fixed address, or a DHCP reservation on your router, so you can always find
  the admin remote.

## Services (all optional)

Skyhold shows the time, timers, drawing and a guest Wi-Fi code on its own. Everything else comes
from services you run yourself, each connected through a plugin:

| Service                                                   | What it adds                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Home Assistant](https://www.home-assistant.io/)          | Weather, calendars, lights, presence, the doorbell and cameras, to-do lists  |
| [Mealie](https://mealie.io/)                              | Recipes to cook from step by step, the meal plan and the shopping list       |
| [Immich](https://immich.app/)                             | Family photos and a slideshow                                                |
| [Music Assistant](https://www.music-assistant.io/)        | Music on the hub and the house's speakers                                    |
| [Audiobookshelf](https://www.audiobookshelf.org/)         | Each person's audiobooks and podcasts, carrying on from where they left off  |
| YouTube and YouTube Kids                                  | Video, with separate accounts for adults and children                        |
| UK Transit (TfL and National Rail)                        | Line status and live departures                                              |
| [Seneschal](https://github.com/Chris-McQuiggan/Seneschal) | Asking the panel for things by voice, with a voice satellite in the room     |
| An MQTT broker, such as Home Assistant's Mosquitto        | Automations: start timers, raise notifications, wake the screen, and more    |
| Phones, Home Assistant or Music Assistant (casting)       | Send music, video and pictures to the hub, which shows up as a DLNA renderer |

Each is optional, and the panel hides apps for services that are not set up. See
[Connecting services](services.md) for how to connect them.

## Optional extras

- **A presence sensor**, such as a motion sensor in Home Assistant. With one, the screen stays on
  while someone is in the room and turns off when they leave; without one, it turns off after a
  while without being touched.
- **A USB microphone**, so that the hub can be
  [the voice satellite in its room](services.md#the-hub-as-a-voice-satellite). A conference speakerphone hears best from
  across a kitchen.
- **A keyboard**, kept away from the screen, for maintenance. The household never needs one.

Next: [Installing Skyhold](install.md).
