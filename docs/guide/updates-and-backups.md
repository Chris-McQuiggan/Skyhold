# Updates and backups

## Skyhold updates

The hub checks for a new release once a day and tells you when there is one. It downloads nothing
until you ask. To install it, choose **Download and install**:

- on the panel, in **Settings › System › Updates**; or
- on the admin remote, on the **Updates** page.

Both show the release notes, how large the download is, and how far it has got. Skyhold restarts
to finish, which takes a minute or so. The admin remote's page reloads when Skyhold is back, and
you stay signed in.

To stop being reminded of a version you do not want, choose **Skip this version** in either place.
You can still install it from there later, and the hub tells you about the next version as usual.

Updates can also download and install by themselves in a quiet hour, except versions you skipped.
This is off by default: set `updates.quietHour` (0 to 23) in the hub's configuration.

If an update causes a problem, the admin remote's **Roll back** reinstalls the previous version.
It is offered only when the previous version can still read the hub's data; otherwise going back
means restoring a backup.

Every release is signed, and the hub installs only releases signed with the same key as the one
it was installed from. Pre-releases are never installed.

## Operating system updates

The installer turns on Debian's automatic security updates, which install daily without restarting
the machine. The admin remote's **Updates** page shows whether they are running, which updates are
waiting, and whether the machine needs a restart, with a **Reboot** button. Other updates are
installed on the hub as usual:

```sh
sudo apt-get update && sudo apt-get full-upgrade
```

## Backups

A backup holds the hub's settings, layouts, apps and service connections, and optionally their
keys. Make one from the admin remote's **System** page with **Download backup**.

- To include the keys and passwords for your services, enter a **backup passphrase**. The keys are
  encrypted with it, and you need it to restore them. Keep it somewhere safe, such as a password
  manager: without it, a restore has to leave the keys out.
- Keep the backup file somewhere other than the hub.

A backup does not include:

- the sign-ins inside web apps, such as YouTube: each person signs in again after a restore;
- the volumes and sound output, which belong to that machine;
- the hub's certificate and `/etc/skyhold/secrets.env`.

A restore never changes the admin account or who may reach the admin remote.

## Restoring a backup

On the admin remote, open **System › Restore a backup** and choose the file. The admin remote
shows when and where the backup was made and what it holds, and asks for the passphrase if it
holds keys. You can restore without the keys and enter them again afterwards.

Before restoring, the hub keeps a copy of its current settings, so **Undo the last restore** can
put them back. Skyhold restarts to finish, and you sign in again.

A backup can be restored onto a different hub, for example after replacing the computer. A backup
from a newer version of Skyhold cannot be restored onto an older one: update first.

## Files on the hub

If you edit files on the hub yourself, also keep a copy of these, kept as private as the hub
itself:

| File                                 | What it holds                                          |
| ------------------------------------ | ------------------------------------------------------ |
| `/var/lib/skyhold/data/config.jsonc` | The hub's configuration (also in the backup)           |
| `/etc/skyhold/kiosk.env`             | Screen and session settings                            |
| `/etc/skyhold/secrets.env`           | Passwords and keys you put there yourself, unencrypted |

Next: [Troubleshooting](troubleshooting.md).
