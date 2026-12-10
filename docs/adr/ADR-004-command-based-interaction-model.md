# ADR-004: Skyhold Uses a Command-Based Interaction Model

## Status

Accepted

## Context

Skyhold supports multiple interaction methods:

- Touch
- MQTT
- Future voice interfaces
- Plugin SDK requests
- Future remote administration

Without a common execution model, functionality would need to be implemented repeatedly for each input method.

## Decision

All user actions other than direct drawing are represented as commands executed through a central
command registry.

Each command definition has a stable `commandId`, argument schema, exposure, optional
on-device confirmation requirement and handler. Exposure controls which channels can request a
command. Plugin requests travel through the SDK and require an explicit host grant for that
plugin instance, in addition to the command's `plugin` exposure. MQTT, voice or plugin requests
that require local confirmation remain pending until an explicit on-device UI approval; the
requesting channel cannot approve or complete the action. UI-only commands are not requestable
through MQTT, voice or plugins. The v1 default exposure table is maintained in
[the canonical design](../skyhold.md#41-state-and-commands). Examples include:

- widget.open
- widget.close
- timer.start
- media.pause
- notify.dismiss
- entities.call

Input methods invoke commands rather than directly modifying state.

## Consequences

### Benefits

- Consistent behaviour across interfaces.
- Simplified permissions and validation.
- Easier automation support.
- Easier future voice integration.

### Costs

- Additional abstraction layer.
- Command lifecycle management required.

## Alternatives Considered

### UI-Driven Actions

Rejected because logic becomes duplicated across interfaces.

### Direct State Mutation

Rejected because validation and auditing become inconsistent.

### Separate APIs Per Input Method

Rejected because feature development would become increasingly expensive over time.
