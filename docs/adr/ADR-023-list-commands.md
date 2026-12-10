# ADR-023: List Commands

## Status

Accepted

Date: 2026-11-23

## Context

Shopping and to-do lists bind to the provider-neutral `lists` capability, and several providers
may each supply several lists: Mealie's shopping lists and Home Assistant to-do lists in v1
([capability catalog](../architecture/capabilities.md)). The design deferred commands for changing
items to the Lists widget (design 8.4). Every action except direct drawing is a command
([ADR-004](ADR-004-command-based-interaction-model.md)), and widgets never call a provider
directly, so ticking an item off on the hub needs a command.

The [Mealie plugin](../plugins/mealie.md) is the first provider that needs writes (its decision
D3). The choice is between provider-neutral core commands, routed by list id like the `media.*`
commands with a `player` argument ([ADR-021](ADR-021-media-players-and-commands.md)), and plugin
commands per provider ([ADR-011](ADR-011-plugin-registered-commands.md)).

## Decision

- **Commands.** Four provider-neutral core commands:

  | Command                        | Arguments      | Behaviour                                     |
  | ------------------------------ | -------------- | --------------------------------------------- |
  | `lists.add`                    | `list`, `text` | Adds an unchecked item at the end of the list |
  | `lists.check`, `lists.uncheck` | `list`, `item` | Sets the item's checked state                 |
  | `lists.remove`                 | `list`, `item` | Deletes the item                              |

- **Routing.** `list` and `item` ids carry the provider instance prefix
  ([ADR-020](ADR-020-capability-queries.md)). The core routes each command to the instance that
  provides that list, as `command.invoke`, and refuses ids from two instances in one command. A
  provider that cannot write a list reports it read-only in its `lists` state, and commands to it
  fail with an explicit result.
- **Text.** `text` is plain text, trimmed, 1 to 200 characters. The provider stores it in its
  simplest item form (for Mealie a note item; for Home Assistant a to-do item summary).
- **Exposure.** `ui` only in v1, in the design's v1 exposure table. MQTT exposure, for example
  adding an item from a Home Assistant automation, is a later decision. Voice is a v2 decision.
- **Confirmation.** None: the commands change a list on the household's own screen.
- **State.** The provider stays authoritative. The core holds the last reported lists for
  display; the widget shows a change as pending until the provider's next state update confirms
  or contradicts it.
- **Provider extras.** Actions that only one provider supports, such as adding a recipe's
  ingredients with Mealie's recipe link, are plugin commands under ADR-011, not further `lists.*`
  commands.

## Consequences

### Benefits

- The Lists widget works the same for every provider, and a provider can be replaced without
  changing it.
- Remote reach stays closed in v1; opening it later is one row in the exposure table.

### Costs

- The `lists` schema must carry list and item ids, a read-only flag and item order.
- Providers without push (Mealie) show other devices' changes only after their next poll.

## Alternatives Considered

### Plugin commands per provider

Rejected. The Lists widget would need to know each provider's commands, which breaks binding to
capabilities rather than plugins (design 5.3).

### Expose `lists.add` to MQTT in v1

Deferred. Home Assistant's own Mealie and to-do integrations already add items from automations,
and every MQTT exposure change needs its own approval.
