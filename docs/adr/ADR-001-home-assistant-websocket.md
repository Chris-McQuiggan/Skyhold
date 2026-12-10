# ADR-001: Home Assistant Uses WebSocket API as Primary Transport

## Status

Accepted

## Context

Skyhold requires real-time access to Home Assistant entities, calendars, weather data, camera metadata and household events.

Several integration approaches were considered:

- Home Assistant WebSocket API
- Home Assistant REST API
- MQTT-only integration
- Custom integration running inside Home Assistant

## Decision

The Home Assistant plugin will use the Home Assistant WebSocket API as its primary transport.

The plugin will maintain a persistent connection and subscribe to entity state updates and events.

MQTT remains available as an integration surface for Skyhold but is not the primary Home Assistant transport.

## Consequences

### Benefits

- Real-time updates.
- No polling requirements.
- Officially supported Home Assistant API.
- Access to the full Home Assistant data model.

### Costs

- Persistent connection management required.
- Additional reconnect and health handling logic.

## Alternatives Considered

### REST API

Rejected due to polling requirements and delayed updates.

### MQTT Only

Rejected because it exposes only a subset of Home Assistant functionality and depends on user configuration.

### Custom Home Assistant Integration

Rejected due to increased maintenance burden and tighter coupling.
