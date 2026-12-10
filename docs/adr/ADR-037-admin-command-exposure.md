# ADR-037: Admin-set command exposure

## Status

Proposed

Date: 2026-12-04

Scheduled for v2, to keep v1's scope fixed. Until it is
accepted and built, the v1 exposure table in
[the design, section 4.1](../skyhold.md) stays fixed in code.

## Context

Each command in the registry declares the channels that may invoke it (`ui`, `mqtt`, `voice`,
`plugin`), and the registry refuses any other channel (design 4.1,
[ADR-004](ADR-004-command-based-interaction-model.md)). Of the v1 commands, about 15 are open to MQTT and
the rest are `ui`-only. Many are `ui`-only only because nobody needed them elsewhere yet
(`widget.minimize`, `media.next`, `timer.extend`, `lists.add`), and an owner who automates the
hub from Home Assistant has to wait for a release to use them. Others are `ui`-only on purpose:

- `settings.update` sits behind the settings PIN;
- `web.type` types into a web app's focused field, perhaps a password, and is never logged;
- `web.navigate` and `web.open-item` steer a signed-in web app;
- the hub player on speakers is screen-only ([ADR-021](ADR-021-media-players-and-commands.md) D3);
- on-panel approval for protected devices (design 4.1) must not be bypassed by a channel that
  cannot show the request.

Admin operations are not commands (ADR-031), so "admin" is not a channel and is not part of
this decision.

## Decision

1. **The code declares a default and a ceiling.** Each command keeps its `exposure` (the
   approved default) and gains `exposable`: the channels it could be opened to at all. A command
   that cannot work on a channel (for example one that needs the screen's touch context, or
   `media.report` from the renderer) leaves that channel out of `exposable`, and the admin
   cannot choose it.
2. **Sensitive commands are marked.** A command whose opening needs care declares
   `sensitive: "<reason key>"` (the PIN, typing, steering signed-in apps, speakers, device
   approval). It is still `exposable` where it can work.
3. **The admin remote sets overrides.** A new **Commands** page lists every command with its
   description, its default channels and a switch per exposable channel. The admin can turn a
   channel on or off; a command returns to its default with **Reset**. Overrides are saved in
   `config.jsonc` (`commands.exposure`: command id to channel list), validated against
   `exposable` on load and on save, and an override that names an unknown command or channel is
   dropped with a warning in the log.
4. **Opening a sensitive command warns.** Its switch carries a warning icon and a **?** button
   that opens a popover explaining, for that command's reason, what anyone who can publish on
   the broker could then do (for example: "anyone with access to your MQTT broker could type into
   any web app on the panel, including a password field"), how the MQTT allowlist and broker
   accounts limit that, and how to reverse it. Turning it on asks for the admin password again
   (re-authentication, as for other dangerous admin operations) and a confirmation that names
   the command.
5. **What the override never changes.**
   - Plugin requests still need a per-instance host grant ([ADR-002](ADR-002-plugin-isolation-boundary.md)); opening a command to
     `plugin` only makes it grantable.
   - Commands that need local confirmation (design 4.1) still wait for approval on the panel
     whatever channel invokes them.
   - Argument schemas, the per-user MQTT allowlist and `ui`-only state stay as they are.
   - A command cannot be closed to `ui` where the panel itself depends on it; `ui` is not offered
     as a switch for those.
6. **Applied at once and audited.** The registry reads the effective exposure on each request,
   so a change applies without a restart. Every change goes in the admin audit log with the
   command, the channels before and after and whether it was sensitive. Home Assistant discovery
   is republished, so commands newly opened to MQTT appear there and closed ones go.
7. **The default is the approved table.** A hub with no overrides behaves exactly as the v1
   exposure table, and `packages/core/test/registry.test.ts` keeps checking that table against
   the defaults. A backup carries the overrides with the configuration; restoring it restores
   them.

## Consequences

### Benefits

- Owners can automate more from Home Assistant without waiting for a release.
- Owners can also close a channel they do not want, such as interrupting notifications from
  MQTT.
- The approved defaults, host grants and on-panel approval stay in force, and every change is
  visible in the audit log.

### Costs

- Opening a sensitive command to MQTT moves trust to everyone who can publish on the broker. The
  warning, the re-authentication and the audit log make that a deliberate choice, but they do not
  prevent it.
- Every command needs an `exposable` declaration and, where it applies, a sensitivity reason
  with translated warning text.
- Support and bug reports must state which overrides are in force; the admin overview shows a
  count of overridden commands.

## Alternatives Considered

### Keep exposure fixed in code

Safe and simple, but every new automation waits for a release, and owners cannot close a
channel they do not use.

### Let the admin open only non-sensitive commands

Rejected in favour of allowing sensitive commands too, behind a comprehensive warning: the
administrator of the hub usually runs the broker too, and can judge the risk for their household.

### Expose everything to MQTT and rely on the allowlist

The allowlist limits who may publish, not what a trusted publisher may do; a compromised Home
Assistant would gain typing into web apps and the settings PIN at once.
