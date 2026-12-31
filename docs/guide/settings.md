# Panel settings

Open **Apps › Settings** on the panel. The settings are for the whole household: there are no
personal profiles, and everyone sees the same screen.

| Tab      | What it holds                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| General  | Language, time zone, the timer sound, and the volumes                                                                        |
| Display  | **Edit layout**, the theme, high contrast, reduced motion, the screen's height, the reach zones and where notifications open |
| Dock     | Which apps are pinned to the dock, their order, and whether apps that are not set up are shown                               |
| Media    | How far the skip buttons jump in books and podcasts                                                                          |
| Security | The settings PIN                                                                                                             |
| System   | Updates, **Run setup again**, and the admin remote's address under **Advanced**                                              |
| Status   | Anything that is not working, such as a service that cannot be reached                                                       |

## Changing the home screen layout

1. Open **Settings › Display › Edit layout** (it asks for the settings PIN if one is set).
2. The screen shows each element as a placeholder, with the reach zones down the side.
   - Drag an element to move it, or tap it and then tap where it should go.
   - Drag the handles between rows and between elements to resize them.
   - Add elements from the picker in the dock, and drop an element on the dock to remove it.
   - Each element has its own **Settings**, such as which calendars or lists it shows.
3. Tap **Done**.

Skyhold advises where each element works best, and warns if you put one out of reach, but lets
you do it. **Reset to default** puts back the default layout, which the administrator can set on
the admin remote.

## Theme

Choose light, dark, or automatic, which follows the time of day. **High contrast** makes text and
edges stronger. **Reduced motion** stops animations, and makes alarms show a steady highlight
instead of pulsing.

The administrator can also set a special theme on the admin remote, for a range of dates or every
year around an occasion such as Christmas or Easter.

## Volumes

| Volume          | What it covers                          | Needs the PIN to change |
| --------------- | --------------------------------------- | ----------------------- |
| Master          | Everything the hub plays                | Yes, if a PIN is set    |
| Media           | Music, books, video, casts and web apps | No                      |
| Alarms          | Timers                                  | Yes, if a PIN is set    |
| Notifications   | The doorbell and other alerts           | Yes, if a PIN is set    |
| Voice assistant | What the hub's own voice satellite says | Yes, if a PIN is set    |

Turning Alarms or Notifications to 0 silences them, but they still show on screen.

While a [voice assistant](services.md#voice-with-seneschal) listens or speaks, everything plays more quietly, so that
you are heard. These volumes stay as they are. In the admin remote, under **Configuration**, you can have music and video
muted meanwhile instead.

If the hub is [a voice satellite itself](services.md#the-hub-as-a-voice-satellite), **Voice assistant** and a switch for
its microphone are here too.

## The dock

Under **Settings › Dock**, choose up to six apps to pin to the dock. **Rearrange apps** changes the
order of the **Apps** list: drag an app, or tap it and then the place it should go.

## The settings PIN

The settings PIN is optional and off by default. It is a child lock, not a password: everyone who
knows it gets the same access. When set, it guards:

- every settings tab except **Status** (the volumes stay in view, but changing Master, Alarms or
  Notifications asks for it);
- editing the layout;
- actions the administrator has chosen to protect.

Set, change or remove it under **Settings › Security**. If it is forgotten, the administrator can
remove or change it from the admin remote's **Security** page. After several wrong tries the panel
makes you wait before trying again.

Next: [MQTT and automations](mqtt.md).
