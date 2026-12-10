# ADR-018: Identifying MQTT Clients for Allowlists

## Status

Accepted

Date: 2026-11-22

## Context

Design 6 requires MQTT `alarm` and `interrupt` notifications to come only from an explicitly
allowlisted, authenticated MQTT client (for example Home Assistant raising the doorbell
interrupt), and MQTT ingress to be rate-limited per client. The v1 acceptance criteria rely on
this for the doorbell's MQTT ingress path.

The broker authenticates clients, but MQTT does not tell a subscriber who published a message.
Skyhold receives `skyhold/<id>/notify` and `cmd/<commandId>` as a subscriber, so the bridge
cannot know which client sent a request. An MQTT 5 user property naming the client is chosen by
the sender, so it proves nothing.

Without more, every MQTT request would be unidentified (source `mqtt`) and could never match an
allowlist entry, and rate limiting could only be global.

## Decision

An identified ingress subtree, with the broker's access control vouching for the identity:

- Topics `skyhold/<id>/from/<client>/cmd/<commandId>` and
  `skyhold/<id>/from/<client>/notify`, with the same payloads and replies as the
  unidentified ones. Requests there get the source `mqtt:<client>`.
- The documented broker ACL allows each user to publish only under its own `<client>` segment.
  For Mosquitto: `pattern write skyhold/+/from/%u/#`, with no other user granted write access
  to `skyhold/+/from/#`. The setup guide and health checklist say that the allowlist is only
  as strong as this ACL.
- The allowlist names broker usernames (`mqtt:homeassistant`). Rate limits apply per `<client>`,
  plus a shared limit for the unidentified topics.
- The plain `cmd/` and `notify` topics are unidentified: `info` and `notice` only.
- A configuration option, `mqtt.allowUnidentifiedAlarms` (default `false`), lets alarm and
  interrupt notifications through from the unidentified topics too, for brokers where per-client
  ACLs are not practical. Enabling it is the user's informed choice; the health checklist shows
  it as a warning while it is on.

The topic table in design section 6 lists the topics. With another `mqtt.baseTopic`, the ACL
uses it in place of `skyhold`.

## Consequences

### Benefits

- The doorbell's MQTT path can satisfy the allowlist requirement with standard broker features.
- Per-client rate limits become possible.
- Clients that need no privileges keep using the simple topics.

### Costs

- Correct behaviour depends on the broker ACL, which Skyhold cannot verify. A misconfigured
  broker would let any client claim any identity.
- Home Assistant automations must publish to the longer topic for alarms and interrupts.

## Alternatives Considered

### MQTT 5 user property carrying the client id

Rejected: the sender chooses it, so any client could claim to be Home Assistant.

### A shared secret in the payload

Rejected: it puts a credential into automations and broker logs, and is easy to leak.

### Only the Home Assistant WebSocket path for interrupts

Possible, but the design requires both ingress paths for the doorbell (acceptance criteria).
