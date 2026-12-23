# ADR-042: Use What Is Valid in config.jsonc, and Say What Is Used Instead

## Status

Accepted

Date: 2026-12-23

Amends the last sentence of [ADR-028](ADR-028-plaintext-secrets-env.md) "Never in other places":
a value in `config.jsonc` that looks like a secret no longer makes the hub ignore the whole file.

## Context

The hub ignored all of `config.jsonc` when any part of it was invalid, or when a value that
looks like a secret stood where an environment variable's name belongs. One mistake therefore
stopped every plugin instance, MQTT and the other host settings, and the single reported problem
did not say what the hub was doing instead. On a development machine an
`admin.initialPasswordFromEnv` holding the password itself (rather than the name of the variable
that holds it) took every plugin down with it.

Ignoring the whole file also fell back to the admin remote's defaults, which turn it on. So a
mistake in a file that set `"admin": { "enabled": false }` could open the admin remote.

## Decision

The hub loads what it can use, drops what it cannot, and reports each dropped part with what it
uses instead (`apps/shell/src/config.ts`, `usable`). The health model shows the problems as one
`degraded` entry for the configuration, as before.

- **A file that is not valid JSONC, or not a JSON object,** is still ignored as a whole: every
  setting uses its default, and the problem says so.
- **Plugin instances** are checked one at a time. An instance that is invalid, holds a value
  where a variable name belongs (`settingsFromEnv`, `credentialsFromEnv`), or reuses another's
  instance id does not start; the others do. The value is never used, logged or repeated, which
  is the purpose of the ADR-028 rule.
- **The `admin` section** is checked as a whole. Any mistake in it, including the address rules
  checked on save, turns the admin remote off (`{ "enabled": false }`) until it is fixed. It
  never falls back to the admin defaults, so a mistake cannot open what the file meant to close
  or widen who may connect.
- **Any other setting** that is invalid or unknown is dropped and its default used, a setting at
  a time. A setting that its section requires (`mqtt.url`, `wifi.ssid`) drops the section:
  without a broker URL MQTT is off. Settings checked together fall back together: MQTT topics
  that overlap use the default base topic and discovery prefix, and notification timeouts over
  24 hours use the default timeouts.
- **Messages** name the setting, the reason and the fallback, for example
  `webViews must be a whole number: using 3`, and never repeat a value. The fallback shown is
  read from the same default the hub applies, so the two cannot disagree. They are shown in the
  reader's language ([ADR-043](ADR-043-health-text-in-locale-files.md)).
- **Environment overrides** (`SKYHOLD_MQTT_URL` and the others) apply after this, as before.
- **Saving from the admin remote is unchanged:** an invalid change is still refused whole, with
  every reason, and nothing is written.

## Consequences

### Benefits

- One mistake no longer takes down unrelated parts of the hub.
- The administrator sees what was ignored and what the hub does instead, on the panel and on the
  admin remote.
- An invalid admin section can no longer turn the admin remote on.

### Costs

- A hub can run with part of its intended configuration, so a problem is easier to overlook.
  The configuration entry in the health model stays `degraded` until the file is fixed.
- Every host setting needs a single defined default and a fallback message. A setting added
  without one fails the tests.
- A mistake in the `admin` section now turns the remote off, where before it ran with the
  defaults. It is fixed in the file on the host.

## Alternatives Considered

### Keep ignoring the whole file

Simple, but one mistake stops everything, and the fallback to the admin defaults can open the
admin remote.

### Fall back a section at a time

Easier to explain, but a single bad value (a dim brightness of 500) would reset every display
power setting, and an invalid admin section would still need its own rule.

### Fall back field by field in the admin section too

Convenient for a typo, but dropping an invalid `proxy` would accept direct connections the
proxy setting was meant to stop. The admin remote is off instead.
