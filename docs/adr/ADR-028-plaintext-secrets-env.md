# ADR-028: Root-Only Plaintext Secrets File for v1, Kept as an Optional Choice

## Status

Accepted

Date: 2026-11-24

This complements [ADR-014](ADR-014-credential-storage.md): the encrypted credential store is the
recommended way to hold secrets, and this file is an optional alternative.

## Context

Plugin instances need URLs and secrets, such as the Home Assistant token and service API keys.
The host configuration (`config.jsonc`) never holds secrets. It names environment variables
(`settingsFromEnv`, `credentialsFromEnv`), and the values come from the environment. The admin
remote's initial password (ADR-031) also comes from the environment. On an appliance the shell runs
from `skyhold-kiosk.service`, whose `kiosk.env` is world-readable (display settings only).

## Decision

- **The file.** Secrets and service URLs for an appliance go in `/etc/skyhold/secrets.env`,
  owned by root with mode 0600. `skyhold-kiosk.service` loads it with `EnvironmentFile=`.
  systemd reads it as root at start and passes the values to the hub's environment. The kiosk
  user never reads the file. The values are visible only in the hub's own process environment,
  to that user and root.
- **Setup creates it.** `skyhold-setup` creates the file once from `secrets.example.env`,
  with every key commented out and the plaintext warning at the top, and never overwrites it. On
  every run it resets the owner and mode to root and 0600.
- **An option, not the recommendation.** Credentials set on the admin remote go to the ADR-014
  store, which takes precedence over the environment. The hub never writes this file.
- **Never in other places.** Secrets never go in `config.jsonc`, `kiosk.env`, logs or the
  repository. A value in `config.jsonc` that looks like a secret makes the hub ignore the file
  (existing behaviour). [ADR-042](ADR-042-partial-host-config.md) narrows this: the
  plugin instance holding it does not start, and the rest of the file applies.

## Consequences

### Benefits

- Root-only, with no secrets in world-readable files or in the configuration.
- The same environment-variable contract as development (`docs/environment.md`), so plugins and
  the configuration format do not change.

### Costs

- **Plaintext on disk.** Anyone with root, or with the disk or SD card, can read the secrets.
  Rotating a token means editing the file and restarting the unit.
- Two ways to supply secrets; the store takes precedence when both supply one.

## Alternatives Considered

### Secrets in `kiosk.env`

That file is world-readable, so it is rejected.

### systemd `LoadCredentialEncrypted=` per secret

Encrypts each secret at rest, but needs `systemd-creds encrypt` for every value; the ADR-014 store
does this once for a wrapping key instead.
