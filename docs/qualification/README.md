# Qualification

Checks that need the real panel, host, broker and services, and so cannot run in CI
([ADR-013](../adr/ADR-013-testing-and-ci.md)). A person runs them on the hardware.

| Document                      | Covers                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [v1 checklist](v1.md)         | The [v1 acceptance criteria](../skyhold.md#16-v1-acceptance-criteria) on the x86 laptop and the Dell C5522QT |
| [Voice checklist](voice.md)   | The [Seneschal plugin](../plugins/seneschal.md) on the hub, with a real satellite. No release waits for it   |
| [Spikes](../spikes/README.md) | Hardware spikes, run before building                                                                         |

The Raspberry Pi 5 is qualified against the same checklist later, and does not hold up v1
([design 13](../skyhold.md#13-hardware-qualification)).

Record no passwords, tokens, keys, private photos or household addresses in these documents.
