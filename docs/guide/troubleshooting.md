# Troubleshooting

## Where to look first

- **On the panel:** **Apps › Settings › Status** lists anything that is not working, with the
  reason. Its tab shows a count when something needs attention.
- **On the admin remote:** **Health** shows each service and part of the hub, with **Retry** and
  **Restart**; **Logs** shows what the hub has been doing.

## An app is missing from the panel

Apps whose service is not connected, or not working, are hidden. Check **Settings › Status** on
the panel or **Health** on the admin remote. To show such apps anyway, marked **Not set up**, turn
on **Settings › Dock › Show apps that are not set up or not working**.

## A service shows old information

When a service cannot be reached, or sends something Skyhold cannot use, the panel keeps showing
the last good information with its age, and the service shows as degraded. Check that the service
is running and that its key has not expired, then use **Retry** on the admin remote's **Health**
page.

## The panel does nothing when asked by voice

- **Is it connected?** **Health** on the admin remote says when the voice assistant cannot be reached, or no
  longer accepts the panel's pairing. In that case pair the panel again.
- **Is it allowed?** On the **Configuration** page, open the instance's **Network and permissions** and see
  that what was asked for is ticked.
- **Is it the right room?** A request is for the panel in the room where it was made. **Test connection** says in
  which room Seneschal has this panel. Seneschal's **Display clients** page changes it.

## The hub's own voice satellite does not hear or answer

The admin remote's **Voice satellite** page says how it is:

- **It is not running, or Home Assistant is not connected:** look at the **Logs** page, and see in Home Assistant under
  **Settings › Devices & services** that the satellite was added.
- **The microphone is switched off:** tap the small red microphone beside the assistant on the panel. A
  switch in Home Assistant, on the satellite's own page, turns it off too.
- **The hub finds no microphone,** or the one chosen is not there: plug it in again. It is used within a few seconds.
- **It answers itself, or hears badly while music plays:** turn on **Take what the hub plays out of what it hears**, or
  turn it off if the microphone does that by itself.
- **The first words of an answer are missing:** a screen that plays the sound takes a moment to wake. Another sound
  output avoids that.

## A timer set by voice is not on the panel

On the admin remote's **Panel** page, **Where timers are kept** says where they are now, and why:

- **No voice assistant,** or no satellite that is the panel's own: in Seneschal, open **Display clients** and choose
  the satellite that stands with this panel. Its room alone is not enough.
- **The satellite has no timer list:** the hub needs the [Home Assistant](services.md#home-assistant) plugin, and
  Home Assistant 2026.12 or later.
- **Until no timer runs or rings:** the panel changes over when the timers that it has now are done.
- **Kept by this hub, as chosen:** choose **Automatic** to share them.

A timer that was set in another room is on that room's satellite only.

## The admin remote does not load

1. **Use the address shown on the panel**, under **Apps › Settings › System › Advanced › Admin
   remote**, including `https://` and the port (8443 by default). From another network segment
   (VLAN), use the IP address: names ending `.local` often do not work across them.
2. **Make sure it is on.** If no first password was set, the panel says it is off. Set one on the
   hub with `sudo dpkg-reconfigure skyhold`.
3. **Expect a certificate warning** the first time; see [Signing in](admin-remote.md#signing-in).
4. **Allow your network.** By default the admin remote accepts only devices on the hub's own
   networks. To allow another range, such as `10.0.1.0/24`, edit the hub's configuration:

   ```sh
   sudo -u skyhold editor /var/lib/skyhold/data/config.jsonc
   ```

   and set, keeping `"local"`:

   ```json
   { "admin": { "allowFrom": ["local", "10.0.1.0/24"] } }
   ```

   Then restart Skyhold with `sudo systemctl restart skyhold-kiosk`.

The [deployment guide](https://github.com/Chris-McQuiggan/Skyhold/blob/master/apps/shell/deploy/README.md#admin-remote-cannot-be-reached)
has further checks.

## The picture is the wrong way round, or touch is off

- **Rotation:** run `sudo dpkg-reconfigure skyhold` on the hub, or change it on the admin remote's
  **Kiosk** page.
- **Touch in the wrong place:** touch follows the rotation by itself. For a small offset, set the
  touch calibration on the **Kiosk** page.

Changes on the **Kiosk** page are tried first: if you do not keep them, the hub puts the previous
settings back by itself after a couple of minutes, so a bad setting cannot leave you with a blank
screen.

## Safe mode

If Skyhold stops several times while starting, it starts in **safe mode**: services are turned off
and the panel's **Settings › Status** says so. Check the admin remote's **Health** and **Logs**,
fix the problem, then tap **Start normally** on the panel.

## The screen goes off too soon, or stays on

The administrator sets when the screen dims and turns off, and whether presence, touch or both
count, in the admin remote's **Configuration**. With a presence sensor, check that it is working:
without fresh information from it, the screen stays on rather than risk turning off while someone
is there.

## Reading the logs on the hub

```sh
sudo journalctl _UID=$(id -u skyhold) -f                          # the hub's log, live
sudo journalctl _UID=$(id -u skyhold) | grep -E ' (WARN|ERROR) '   # problems only
sudo journalctl -u skyhold-kiosk                                  # starts and stops
```

The admin remote's **Logs** page shows the same log, with filters. **Record from** chooses how
much detail the hub keeps.

## Getting help

Before [opening an issue](https://github.com/Chris-McQuiggan/Skyhold/issues/new/choose), download
**Download diagnostics** from the admin remote's **System** page. It holds versions, the hardware,
the configuration with every secret removed, health and recent logs, and can be attached to a bug
report. Check it before sharing it.

Report security problems privately, as the
[security policy](https://github.com/Chris-McQuiggan/Skyhold/security/policy) describes, never in
an issue.
