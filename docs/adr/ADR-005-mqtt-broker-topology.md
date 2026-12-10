# ADR-005: MQTT Broker Topology

## Status

Accepted

## Context

Skyhold uses MQTT for remote commands, state and events, and for sharing selected data such
as timer state between instances. The Home Assistant plugin uses Home Assistant's WebSocket API
for integration; MQTT is a separate integration surface and should not require Home Assistant.

## Decision

- In v1, Skyhold connects as an MQTT 5 client to a separately hosted broker.
- Home Assistant's Mosquitto is the default setup target. Users may configure another compatible
  broker.
- Skyhold does not bundle or host a broker in v1. MQTT requires a reachable broker, but the
  dashboard core must continue operating when MQTT is unavailable.
- Instances using the same broker can exchange only the MQTT data exposed by Skyhold, including
  retained timer state.
- An optional self-hosted broker may be considered later to simplify multi-instance deployments.
  It is not a v1 requirement and must not become a cloud dependency for the core.

## Consequences

- MQTT availability and authentication are configured independently of the Home Assistant plugin.
- Multi-instance MQTT sharing in v1 requires instances to be configured to use a common broker.
- Adding a Skyhold-hosted broker, including its lifecycle, security and setup UX, requires a
  separate implementation decision.

## Alternatives Considered

### Bundle a broker in v1

Deferred. It adds a service lifecycle and security surface when an external broker can already
provide MQTT connectivity and sharing.

### Require Home Assistant Mosquitto

Rejected. Home Assistant is not required by the core, and MQTT should remain usable with another
compatible broker.
