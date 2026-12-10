# ADR-008: Provide Casting Through a DLNA MediaRenderer

## Status

Accepted

## Context

Home Assistant, Music Assistant and phones need a standard way to cast audio and video to Family
Hub. The core should remain independent of provider-specific casting APIs.

## Decision

Use a DLNA/UPnP MediaRenderer plugin for casting. The implementation contract and validation spike
are maintained in [the canonical design](../skyhold.md#46-media-session-and-casting).

## Consequences

- The renderer plugin must interoperate with standard DLNA/UPnP senders.
- The discovery and playback spike remains a prerequisite to implementation.

## Alternatives Considered

### Custom MQTT-Based Casting

A Skyhold-specific casting/control path using MQTT was considered. It was not selected because
the v1 requirement is for Home Assistant, Music Assistant and phones to discover and cast to the
hub through a standard renderer interface; a custom MQTT path would require compatible sender
support rather than providing that interoperability.
