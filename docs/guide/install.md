# Installing Skyhold

Skyhold is installed from a Debian package (a `.deb` file). The package sets the whole machine up:
the kiosk session that shows Skyhold full screen at start-up, the user it runs as, its firewall
rules, and the certificate and settings files it needs.

## 1. Prepare the computer

1. Install **Debian 13** (x86) or **Raspberry Pi OS Lite 64-bit** (Raspberry Pi 5). A minimal
   install without a desktop is best. If you keep a desktop, Skyhold replaces it as the start-up
   session, and gives it back if you remove Skyhold.
2. Create your own user with `sudo` rights, and turn on SSH if you want to manage the machine from
   another computer.
3. Connect the screen, the network and, if you have one, a keyboard for the first steps.
4. Bring the system up to date:

   ```sh
   sudo apt-get update && sudo apt-get full-upgrade
   ```

## 2. Download the package

Packages are on the
[Releases page](https://github.com/Chris-McQuiggan/Skyhold/releases). Download the newest
release that is not marked **Pre-release**:

- `skyhold_<version>_amd64.deb` for an x86 PC or laptop;
- `skyhold_<version>_arm64.deb` for a Raspberry Pi 5.

You can download it on another computer and copy it across, or use the
[GitHub CLI](https://cli.github.com/) on the hub:

```sh
gh release download v1.0.0 --repo Chris-McQuiggan/Skyhold --pattern '*_amd64.deb'
```

Replace `v1.0.0` with the release you want.

## 3. Install it

```sh
sudo apt-get install ./skyhold_1.0.0_amd64.deb
```

The installer asks two questions:

1. **How the screen is turned.** Choose the rotation that makes the picture upright. A screen hung
   in portrait with its normal bottom edge on the right is `90`.
2. **A first password for the admin remote.** It must be at least 12 characters, and you change
   it the first time you sign in. Leave it empty to keep the admin remote off for now; you can set
   it later.

The installer then sets the machine up and prints a report of what it did, and anything left for
you to do. Follow what it says. Once it is done, the hub starts Skyhold full screen, now and at
every start-up.

## Changing your answers later

| Command                               | What it does                                                 |
| ------------------------------------- | ------------------------------------------------------------ |
| `sudo dpkg-reconfigure skyhold`       | Change the rotation, or set the first admin password         |
| `sudo skyhold-setup`                  | Run the setup again, for example after connecting the screen |
| `sudo skyhold-setup --report`         | Show the last report again                                   |
| `sudo editor /etc/skyhold/setup.conf` | Turn parts of the setup off, then run `sudo skyhold-setup`   |
| `sudo apt-get remove skyhold`         | Remove Skyhold and give the desktop back; your data is kept  |

Most other display settings, such as the screen resolution or a touch offset, can be changed
later from the admin remote's **Kiosk** page.

## Installing without questions

To install on several machines, or from a script, answer the questions in advance:

```sh
echo 'skyhold skyhold/rotation select 90' | sudo debconf-set-selections
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y ./skyhold_1.0.0_amd64.deb
```

The admin remote then stays off until you set its password with `sudo dpkg-reconfigure skyhold`.

## Getting back to a console

The hub has no visible way out of Skyhold, on purpose. For maintenance, press
**Ctrl+Shift+Escape** on a keyboard connected to the hub. Skyhold stops and you get a console
login (or the desktop, if the machine still has one). Skyhold starts again at the next boot, or
with:

```sh
sudo systemctl start skyhold-kiosk
```

Next: [Setting up the panel](first-run.md).
