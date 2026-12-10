# Spike Results

Store one result document per spike in this directory, named
`S<id>-<short-name>.md` (for example, `S1-two-person-input.md`).

Use the [spike results template](../templates/spike-results.md) and link evidence where
appropriate. Do not include credentials or other secrets.

Spikes are listed in [design section 14](../skyhold.md#14-risk-spikes). They need the real panel
and host hardware, so a person runs them; harnesses are in
[`apps/shell/probes/m0-spikes`](../../apps/shell/probes/m0-spikes/).

| Spike | Result document                                          | Status                                                                         |
| ----- | -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| S1    | [S1-two-person-input.md](S1-two-person-input.md)         | Pass on the panel host under sway; three-person use untried                    |
| S2    | [S2-overlay-layering.md](S2-overlay-layering.md)         | Pass on laptop and panel, with two shell rules                                 |
| S3    | [S3-fullscreen-in-widget.md](S3-fullscreen-in-widget.md) | Pass on laptop and panel                                                       |
| S4    | [S4-youtube-sign-in.md](S4-youtube-sign-in.md)           | Pass: sign-in with the default UA; two partitions persist independently        |
| S5    | [S5-resource-budget.md](S5-resource-budget.md)           | Pass on the panel (H.264 1080p/4K, VP9 1080p); 4K VP9 fails; Pi 5 non-blocking |
| S6    | [S6-touch-and-pen.md](S6-touch-and-pen.md)               | Pass under sway (ADR-027); cage has no pen input                               |
| S7    | [S7-dlna-discovery.md](S7-dlna-discovery.md)             | Pass with a stand-in renderer (HA `dlna_dmr` and Music Assistant)              |
| S8    | —                                                        | vx: the first step of the [Dell C5522QT plugin](../plugins/dell-c5522qt.md)    |

Pi 5 runs are pending and non-blocking ([design 13](../skyhold.md#13-hardware-qualification)).
