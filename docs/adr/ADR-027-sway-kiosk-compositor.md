# ADR-027: Sway in a Locked-Down Kiosk Configuration

## Status

Accepted

Date: 2026-11-24

This is the kiosk compositor for the Electron host in
[ADR-003](ADR-003-electron-host-platform.md) and design section 7.1.

## Context

Electron needs a Wayland kiosk compositor on Linux appliances. Pen and eraser input on the panel is a v1 requirement (design 7.3; spike S6), for drawing and
for Excalidraw. The [S6 results](../spikes/S6-touch-and-pen.md) on the Dell C5522QT show the
following:

- The panel, the kernel and libinput all report the pen correctly. libinput sees the tip as tool
  `pen` and the other end as tool `eraser`.
- **cage passes no pen input to applications.** cage 0.2.0 has no tablet handling. Cage's
  documentation lists pointer, keyboard and touch only, and cage 0.3 (April 2026) adds no tablet
  support.
- Under a compositor that implements `tablet-v2`, Chromium reports `pointerType` `pen`, and the
  eraser as button 5 with buttons 32. Excalidraw both draws and erases with the pen. This was
  verified first under mutter, then under sway.

cage also maps touch to the whole output layout without applying the output transform. A portrait
panel therefore needs a libinput calibration matrix in a udev rule, and the laptop's built-in
screen must be turned off from inside the session.

## Decision

On Linux, `skyhold-kiosk.service` runs **sway** with a generated, locked-down configuration:

- **Content:** no bar, no borders, no gaps, no workspace or launcher keybindings, and
  `for_window [all] fullscreen enable`. sway starts the Electron app with `exec`, and the session
  ends when the app exits.
- **Outputs:** `output * disable`, then enable the panel output with the configured mode and
  transform. sway counts transforms clockwise, so this mounting ("normal bottom facing right") is
  sway `transform 90`, which wlr-randr reports as wl_output `270`.
- **Input:** `input type:touch map_to_output <panel>` and
  `input type:tablet_tool map_to_output <panel>`. sway then applies the output transform to touch
  and pen, so no calibration matrix is needed for rotation. A matrix stays available for genuine
  offset correction.
- **Cursor:** `seat * hide_cursor`, with an idle timeout for any mouse attached for
  maintenance.
- **Adapter:** the `linux-kiosk` adapter (design 7.2) writes this configuration from the display
  settings. It applies rotation and output changes at runtime through `swaymsg` (IPC) or
  `wlr-output-management`, and derives any touch or pen calibration from the configured
  rotation.

sway is in the Debian and Raspberry Pi OS archives, so ADR-026's `.deb` declares it in
`Depends`.

## Consequences

### Benefits

- **Pen and eraser:** they reach web widgets and Excalidraw.
- **Rotation:** touch and pen follow the output transform without per-mounting udev rules.
- **wlroots tooling:** sway is wlroots-based, so `wlr-randr`, `grim` and
  wlr-output-management work. The M0 probes run with `tools/run.sh --compositor sway`.
- **Maturity:** sway is widely used and maintained, and its input configuration (`map_to_output`,
  `calibration_matrix`, tablet tools) is documented.

### Costs

- **Lockdown is our job.** sway is a general tiling compositor, not a kiosk by design. The
  generated configuration has to keep it to one fullscreen app: no keybindings, no bar, and
  every window fullscreen. That configuration needs tests.
- **Stop order is our job.** The shell is a client of sway, so it must quit before sway goes, or
  it is cut off with whatever it had not saved or closed. `kiosk-session` traps the unit's stop
  signal (`KillMode=mixed`), asks the shell to quit and waits for it (up to 8 s), then ends sway;
  the shell waits for the core to stop cleanly (up to 5 s) before it exits.
- **Package size:** a little larger than cage, with more configuration surface.
- **Re-verification:** output recovery after display power-on through the platform adapter is
  not yet checked on the panel.
- **Pi 5:** Raspberry Pi OS's own desktop uses labwc rather than sway, so sway on the Pi 5 needs
  its own check (design 13).

## Alternatives Considered

### cage

It cannot deliver pen input, which fails S6 and the drawing requirements.

### Patch cage for tablet support

This means maintaining a fork of a compositor whose upstream has not added tablet support. It
costs more ongoing work than configuring sway.

### labwc

labwc is wlroots-based, light, and supports tablets. It is also Raspberry Pi OS's default
compositor. Its kiosk-style lockdown is less established, and it was not tested in S6. It remains
the fallback if sway shows a problem on the Pi 5.

### gnome-kiosk (mutter)

It handled the pen correctly in S6. However, it is much heavier, which matters on the Pi 5, and
it does not support wlr-screencopy or wlr-output-management. The probe and screenshot tooling,
and runtime output control, would have to change.
