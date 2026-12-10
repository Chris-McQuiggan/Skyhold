# ADR-014: Credential Storage Without a Desktop Keyring

## Status

Accepted

Date: 2026-11-22

## Context

Plugin instances and the hub need credentials (the Home Assistant token, service API keys, the MQTT
password, the updates token). Raspberry Pi OS Lite and minimal Debian have no desktop keyring.
Without a secret service, Electron's `safeStorage` uses the `basic_text` backend with a hardcoded
password, which is obfuscation, not protection. `systemd-creds` encrypts with AES-256-GCM under the
TPM2 and/or the root-only host key, and `LoadCredentialEncrypted=` hands the decrypted value to a
service under `$CREDENTIALS_DIRECTORY`. The Pi 5 has no TPM. Plaintext is acceptable for a
home-network appliance as a last resort, but never silently.

## Decision

### Store

- One file, `credentials.bin` (0600) in the app data directory, separate from the database
  ([`apps/shell/src/credentials/`](../../apps/shell/src/credentials/)). Entries are keyed
  `plugin:<instanceId>/<name>` or `hub:<area>/<name>`, encrypted with AES-256-GCM under a random
  256-bit data key (fresh nonce per write, entry key as associated data). Writes are atomic.
- The data key is stored only wrapped by a **key provider**.
- Credentials never appear in logs, settings, the database or error messages; the logger redacts
  values under secret-looking keys. Plugins never read the store: the host passes an instance its
  own credentials in `hello` (ADR-012).

### Key providers, in order

1. **systemd credential (appliances):** `skyhold-setup` creates 32 random bytes with
   `systemd-creds encrypt` (default `--with-key=auto`) as `/etc/credstore.encrypted/skyhold.credkey`;
   the unit declares `LoadCredentialEncrypted=skyhold.credkey`; the wrapping key is the SHA-256 of
   the file's contents.
2. **Electron `safeStorage` (desktops):** only when the backend is a real keyring
   (`gnome_libsecret`, `kwallet*`), never `basic_text` or `unknown`.
3. **Acknowledged plaintext:** `credentials.json` (0600). Saving needs an acknowledgement, from the
   admin remote (`credentials.acknowledgePlaintext`) or `credentials.allowPlaintext: true` in
   `config.jsonc`. Without it nothing is saved, and plugins needing credentials stay `down` with that
   reason. A warning is logged at startup.

- **Where the state shows:** the admin remote's Overview (security notes `credentials-plaintext`,
  `credentials-unavailable`) and Credentials page, with how to enable encryption. The panel shows
  the storage mode quietly under **Settings › System**, never as a health warning: nobody at the
  panel can act on it.
- **Upgrading:** when a provider becomes available, plaintext entries are encrypted, verified,
  and `credentials.json` is deleted. Tokens that were stored in plaintext should be rotated.
- **Provider changes:** an encrypted store whose provider is missing is `unavailable`; nothing is
  read or written and the hub never falls back to plaintext while it exists. The old file is kept
  aside, never deleted silently.

### Backup and restore

A backup includes credentials only when the administrator gives a passphrase: they are
re-encrypted under scrypt (N = 2^15, r = 8, p = 1) then AES-256-GCM, and re-wrapped with the new
device's provider on restore. The passphrase is never stored. Without one, restore asks for each
credential again.

### Web widget sessions

A web widget's account lives as cookies in its `persist:<instanceId>` partition. The package turns
on Electron's `EnableCookieEncryption` fuse
([`electron-fuses.mjs`](../../scripts/electron-fuses.mjs)); Chromium encrypts cookies only with a
desktop keyring, so on appliances partitions rely on file permissions. Backups never include
partitions; after a restore each web widget account signs in again. **Sign out and clear site
data** is on the admin remote ([ADR-031](ADR-031-admin-remote.md)). Partition contents never appear
in logs, snapshots or exports.

### What this protects

| Threat                                            | Encrypted (systemd or keyring)               | Plaintext (acknowledged)  |
| ------------------------------------------------- | -------------------------------------------- | ------------------------- |
| Logs, screenshots, settings exports, the database | Yes                                          | Yes                       |
| A backup file                                     | Yes: needs the passphrase                    | Yes: needs the passphrase |
| A copy of the app data directory                  | Yes: the wrapping key is not in it           | **No**                    |
| Another non-root local user                       | Yes                                          | Yes: file permissions     |
| A plugin instance                                 | Writes are confined; reads are not (ADR-012) | Same                      |
| Stolen disk from a machine with a TPM2            | Yes: the key is sealed to that TPM           | **No**                    |
| Stolen SD card from the Pi 5                      | **No**: the host key is on the same card     | **No**                    |
| Root, or code running as the Skyhold user         | No                                           | No                        |

## Consequences

### Benefits

- Real encryption on headless appliances with a standard Debian component and no new dependency.
- Works where no key store exists, never silently, and upgrades automatically when it can.
- Credentials are machine-bound; backups are portable only with a passphrase.

### Costs

- The setup must run `systemd-creds` as root and the unit must declare the credential.
- The Pi 5's stolen-card gap remains until device-bound keys or disk encryption.
- Because plugin reads are not confined (ADR-012), a malicious plugin running as the Skyhold
  user could read the store file; only first-party plugins load.
- Going back to a build without the cookie fuse signs web widgets out.

## Alternatives Considered

### `safeStorage` everywhere

On Lite installs it falls back to `basic_text`, plaintext in practice.

### A headless GNOME Keyring or KWallet

Needs a boot-time unlock password stored somewhere on the appliance, plus a session bus and daemon.

### A key file readable by the app user

Looks like protection without giving any; plain, clearly labelled storage is more honest.

### Refusing to store credentials without a key provider

Too strict for a home-network appliance.

### Raspberry Pi OTP or firmware-derived keys

Would close the Pi 5 gap, but the tooling is changing and OTP writes are irreversible. A hardening
option after v1.
