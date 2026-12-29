# Skyhold user guide

Skyhold turns a large touch screen into a shared dashboard for the household: the time and
weather, the family calendar, timers, recipes, photos, music, lists and more. It runs on a small
computer behind the screen, works on your home network without any cloud service, and takes its
data from services you already run, such as Home Assistant, Mealie and Immich.

This guide is for the people who set Skyhold up and the people who use it every day. If you want
to change Skyhold itself, start with the
[developer documentation](https://github.com/Chris-McQuiggan/Skyhold#documentation) instead.

## Contents

1. [What you need](hardware.md): the screen, the computer and the services Skyhold works with.
2. [Installing Skyhold](install.md): putting Skyhold on the computer behind the screen.
3. [Setting up the panel](first-run.md): the setup steps shown on the screen the first time.
4. [The admin remote](admin-remote.md): managing the hub from a laptop or phone.
5. [Connecting services](services.md): Home Assistant, Mealie, Immich, music, books, video,
   transport and voice.
6. [Using Skyhold](using.md): the home screen, apps, timers, notifications and cleaning the
   screen.
7. [Panel settings](settings.md): language, theme, layout, sound, the dock and the settings PIN.
8. [MQTT and automations](mqtt.md): controlling Skyhold from Home Assistant and other systems.
9. [Updates and backups](updates-and-backups.md): keeping Skyhold current and your settings safe.
10. [Troubleshooting](troubleshooting.md): what to check when something does not work.

## Words used in this guide

- **Hub:** the computer running Skyhold, together with its screen.
- **Panel:** the touch screen itself, and what it shows.
- **Admin remote:** the management pages for the hub, opened in a browser on another device.
- **Administrator:** whoever looks after the hub. There is one administrator account.
- **Plugin:** the part of Skyhold that talks to one kind of service, such as Home Assistant. Each
  connection to a service is a plugin **instance**, with its own address and key.
- **App:** something you open on the panel, such as Recipes, Draw or Photos.
- **Ambient view:** the home screen shown when nobody is using an app.

## Before you start

Skyhold is at version 0.9 and is still being tested on real hardware; see
[the status page](https://github.com/Chris-McQuiggan/Skyhold/blob/master/docs/status.md) for what
has been checked and what has not. It is provided as is, without warranty. It is not a safety or
security system: do not rely on it for alarms, locks or anything where a failure could cause
harm.
