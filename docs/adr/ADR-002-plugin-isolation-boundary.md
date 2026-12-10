# ADR-002: Plugins Are Isolated Behind the SDK Boundary

## Status

Accepted

## Context

Third-party integrations vary in reliability, resource usage and complexity.

A failure inside a plugin must not compromise the rest of Skyhold.

## Decision

Each plugin instance must be isolated from the core and from other plugin instances. Plugins
communicate with the core only through the versioned SDK boundary; they do not share memory,
object references, or direct access to core state.

The specific runtime, browser sandbox, process, and supervision mechanisms are implementation
decisions. They must preserve this isolation contract and be documented during implementation.

## Consequences

### Benefits

- Plugin failures are isolated from the core and other plugin instances.
- Independent restart and recovery.
- Clear security boundary.
- Easier debugging and monitoring.

### Costs

- Runtime-boundary and inter-process communication complexity.
- Resource overhead for isolated plugin instances.

## Alternatives Considered

### Unisolated In-Process Plugins

Rejected because a plugin failure could affect the core or another plugin.

### Shared Runtime Container

Rejected unless the container provides an equivalent isolation boundary for each plugin instance.
