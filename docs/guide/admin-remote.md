# The admin remote

The admin remote is a set of management pages for the hub, opened in a browser on a laptop or
phone on your home network. It is where you connect services, enter keys and passwords, install
updates, read logs and make backups. It is not a remote control: it never opens apps or plays
anything on the panel.

## Turning it on

The admin remote has no default password, so it stays off until you give it one. If you left the
password empty when installing, set it now on the hub:

```sh
sudo dpkg-reconfigure skyhold
```

Keep the rotation as it is, and enter a password of at least 12 characters.

## Signing in

1. On the panel, open **Apps › Settings › System › Advanced › Admin remote**. It shows the
   address to open, such as `https://192.168.1.20:8443`, and the certificate's fingerprint.
2. Open that address in a browser on the same network.
3. The hub makes its own certificate, so the browser warns that the connection is not private the
   first time. Check that the fingerprint the browser shows matches the one on the panel, then
   continue.
4. Sign in as `admin` with the first password.
5. Choose a new password straight away: at least 12 characters, different from the first one.
   Your password manager can save it.

If the Overview page then recommends removing the first password from the hub, do as it says.

## Its pages

| Page            | What it is for                                                                                |
| --------------- | --------------------------------------------------------------------------------------------- |
| Overview        | Version, health at a glance, available updates and security notes                             |
| Health          | Each service and part of the hub: working, degraded or down, with Retry and Restart           |
| Logs            | The hub's log, live or from earlier starts, with filters and download                         |
| Configuration   | Service connections, MQTT, display power, sound, notifications and alarms, and special themes |
| Hub credentials | The state of the hub's encrypted key store, and keys that belong to the hub itself            |
| Apps            | The apps the panel offers: names, icons and which services each one uses                      |
| App order       | The order of the panel's Apps menu                                                            |
| Layout          | The default home screen layout that the panel's **Reset to default** puts back                |
| Panel           | Mounting height, reach zones, dock and timers, as on the panel, and where timers are kept     |
| Wi-Fi           | The guest Wi-Fi network the panel shows as a QR code                                          |
| Kiosk           | Screen output, rotation, resolution, scale and touch offset                                   |
| Voice satellite | Make the hub a microphone and a voice in the room for Home Assistant                          |
| Updates         | Install Skyhold updates or roll one back, and see the operating system's update state         |
| Security        | Your account, signed-in sessions, allowed networks, the settings PIN and the audit log        |
| System          | Restart Skyhold, reboot, download or restore a backup, download diagnostics, tidy storage     |

On pages that edit, nothing changes until you press **Save** in the bar at the bottom, and the
page warns you before you leave with unsaved changes.

Keys, tokens and passwords are write-only: you can set, replace or clear them, but the admin
remote never shows a saved one. Changing one asks for your password again if you have not entered
it in the last five minutes.

## Who can reach it

By default only devices on the hub's own networks can open the admin remote. To open it from
another VLAN or subnet, add that range on the **Security** page, or see
[Troubleshooting](troubleshooting.md#the-admin-remote-does-not-load). You can also put it behind
a reverse proxy, such as Nginx Proxy Manager; see
[the admin remote design](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/architecture/admin-remote.md#behind-a-reverse-proxy-r10).

The admin remote locks out an address for a while after repeated wrong passwords, and signs you
out after 30 minutes without use.

## A forgotten password

Resetting the admin password needs access to the hub itself, so nobody can do it from the panel
or the network:

1. Put a new first password on the hub with `sudo dpkg-reconfigure skyhold`.
2. Start Skyhold once with `SKYHOLD_RESET_ADMIN=1`: add the line `SKYHOLD_RESET_ADMIN=1` to
   `/etc/skyhold/secrets.env` (`sudo editor /etc/skyhold/secrets.env`), run
   `sudo systemctl restart skyhold-kiosk`, then remove the line again.
3. Sign in with the new first password, and choose a new one.

Next: [Connecting services](services.md).
