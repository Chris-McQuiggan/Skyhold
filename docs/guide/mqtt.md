# MQTT and automations

Skyhold can connect to an MQTT broker, such as the Mosquitto add-on in Home Assistant. Through it,
Home Assistant and other systems can see what the hub is doing and ask it to do things: start a
timer, show a notification, wake the screen, open an app.

## Connecting to the broker

1. In the broker, create a user for the hub. With Mosquitto, that is a Home Assistant user or a
   login in the add-on's settings.
2. On the admin remote, open **Configuration › MQTT**, turn on **Connect to an MQTT broker**, and
   enter the **Broker URL** (for example `mqtt://homeassistant.local:1883`, or `mqtts://` for
   TLS) and the **Broker username**. Save.
3. Enter the broker password on the **Hub credentials** page.

Skyhold then appears in Home Assistant by itself, through MQTT discovery, as a device with:

- sensors for the number of running timers, what is playing and which app is open;
- a switch that turns the screen on and off;
- a number for the hub's Media volume;
- buttons to dismiss the current notification and to wake the screen;
- a `notify` entity, to send the hub notifications.

## Topics

Every topic starts with `skyhold/<id>/`, where `<id>` is the hub's instance id (by default its
host name; shown and changed in **Configuration** on the admin remote).

| Topic                         | What it is                                                            |
| ----------------------------- | --------------------------------------------------------------------- |
| `skyhold/<id>/status`         | `online` or `offline`                                                 |
| `skyhold/<id>/timers/<timer>` | Each timer, so other systems (and other hubs) can show or announce it |
| `skyhold/<id>/event/<type>`   | Events as they happen, such as `timer.finished` or `widget.opened`    |
| `skyhold/<id>/cmd/<command>`  | Ask the hub to do something, with the arguments as JSON               |
| `skyhold/<id>/notify`         | Show a notification                                                   |

## Examples

Start a 10-minute timer called "Pizza":

```sh
mosquitto_pub -t skyhold/kitchen/cmd/timer.start -m '{"durationMs": 600000, "label": "Pizza"}'
```

Show a notice:

```sh
mosquitto_pub -t skyhold/kitchen/notify -m '{"urgency": "notice", "title": "Bins go out tonight"}'
```

Wake the screen:

```sh
mosquitto_pub -t skyhold/kitchen/cmd/display.wake -m '{}'
```

## What MQTT can and cannot do

MQTT can open and close apps, apply layouts, control playback and the Media volume, start and stop
timers, raise and dismiss notifications, wake and turn off the screen, control lights and
switches, and change the photo shown.

Some things are deliberately kept to the screen itself: drawing, editing the layout, lists,
Master, Alarms and Notifications volumes, the settings PIN, and cleaning mode. Actions on locks,
alarm panels and covers wait for someone to confirm them on the screen.

**Alarms and interrupts.** Anyone on the broker can send information and notices. Alarms and
interrupts, which sound and take over the screen, are accepted only from broker users the
administrator has listed under **Who may raise alarms and interrupts** in **Configuration ›
MQTT**. Those users send to `skyhold/<id>/from/<user>/notify` and
`skyhold/<id>/from/<user>/cmd/<command>`, and the broker must stop other users from writing to
their topics.

The full list of commands and their arguments is in the
[core contracts](https://github.com/Chris-McQuiggan/Skyhold/blob/master/packages/core/README.md),
and the MQTT interface in
[the design](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/skyhold.md#6-mqtt-interface).

Next: [Updates and backups](updates-and-backups.md).
