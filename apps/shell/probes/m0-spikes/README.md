# Probe: M0 spikes S1 to S6

A standalone Electron app that exercises the riskiest parts of the shell design on real hardware,
under sway, the production compositor
([ADR-027](../../../../docs/adr/ADR-027-sway-kiosk-compositor.md)). It does not use the shell's
code: it builds the view arrangement the design describes (a `BaseWindow`, one
`WebContentsView` per web widget in its own partition, a transparent overlay view on top) and
measures it. Results are written up in [docs/spikes/](../../../../docs/spikes/README.md).

| Spike | What the probe does                                                                                                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1    | Three stacked views (adult, middle and shared bands). Real kernel multi-touch through a uinput device, then text injected into two and three views at once while others touch         |
| S2    | Overlay view over two input views and a playing video: idle, hidden, toast, wipe and z-order after adding a view; checked with screenshots and real touches                           |
| S3    | Local video, [Excalidraw](https://excalidraw.com/) and [YouTube](https://www.youtube.com/) in three bands; each enters HTML fullscreen, with and without the shell's intercept        |
| S5    | Renderer stand-in, three web views (a calendar-like page, Excalidraw, YouTube home), one playing video and six utility processes; per-process CPU and memory, dropped frames, decoder |
| S6    | Interactive touch and pen page on the real panel (`--mode vt`, sway only); no virtual touchscreen                                                                                     |

## Running

Needs sway, grim, wlr-randr and ffmpeg (`apps/shell/deploy/host/setup-x86-host.sh` installs the
first three), the workspace's Electron (`pnpm install`), and network access for S3 and S5.

```sh
cd apps/shell/probes/m0-spikes
tools/make-media.sh                 # once: H.264 and VP9 test videos, 1080p and 2160p
tools/run.sh s3                     # headless sway, portrait 2160x3840 at scale 2
tools/run.sh s5 -- --video=vp9-2160 --seconds=60
tools/run.sh s1 --mode vt           # compositor on a free VT with a virtual touchscreen (needs sudo)
```

- `--mode headless` (default) runs the compositor with the wlroots headless backend on the Intel
  render node at `--output` (default `2160x3840`, the portrait panel) and `--scale` (default `2`).
  It has no input devices, so the S1 and S2 touch phases are skipped. It does not disturb a
  desktop session.
- `--mode vt` runs the compositor on the first free VT from tty4 to tty12 (never one holding a login session) with DRM and libinput, as `skyhold-kiosk.service` runs it, and
  starts [tools/vtouch.py](tools/vtouch.py): a 10-slot direct-touch uinput device, so libinput,
  sway and Chromium route real kernel touch events. The screen switches to that VT for the run and
  back afterwards. Output is whatever display is connected (on the laptop, its 1920x1080 panel).
- `--compositor sway` (default) runs a generated kiosk config: no bar or borders, every window
  fullscreen, and on a VT touch and pen mapped to `--panel` so input follows `--transform`.
  `--compositor cage` is kept for comparison with the first M0 runs; cage has no pen input, so S6
  needs sway. Compositor output goes to `compositor.log`.
- Probe arguments after `--`: `--video=<h264-1080|h264-2160|vp9-1080|vp9-2160>`,
  `--hwdecode=off` (force software decode; Chromium 156 uses VA-API by default),
  `--gpu=<render node>` (`--render-node-override`), `--seconds=`, `--plugins=`, `--offline=1`
  (local pages instead of Excalidraw and YouTube in S5).

### Runs that take over the screen

Every `--mode vt` run follows two rules, because the panel is in use by the household:

- **It says what is happening.** A full-screen card shows the test, what to do (usually "please
  don't touch the screen") and a countdown for `--intro` seconds (default 6). A banner strip
  stays at the bottom for the rest of the run. Test views are laid out above the banner, and S5
  leaves the banner's process out of its measurements. `--instructions=` replaces the text, and
  `--step="2 of 3"` labels a run in a batch.
- **Ctrl+Shift+Escape ends it and puts everything back.** Under sway the key is a compositor
  binding, so it works whatever has focus. Under `--compositor cage`, the probe's views catch it.
  The probe writes `<out>/aborted`, saves what it has and exits. The session ends, `run.sh` stops the unit
  and the virtual touchscreen, and switches back to the VT that was active before (the desktop).
  `run.sh` then exits 130, so a batch stops as well:

  ```sh
  for v in h264-1080 h264-2160; do
    tools/run.sh s5 --mode vt --compositor sway --panel HDMI-A-1 --transform 90 -- --video=$v || break
  done
  ```

Interactive runs (S6) finish normally on Ctrl+Shift+Escape and write their measurements.

Results go to `~/skyhold-spike-results/<spike>-<mode>-<time>/`: `results.json` (checks and
measurements), `events.json` (raw page events), `probe.log` and small PNG screenshots.

## Limits

- The virtual touchscreen proves routing through the real kernel, libinput, compositor and
  Chromium path; it cannot show the panel's own behaviour (contact size, palm and cloth handling, latency,
  ghost touches). Those need the panel (S1 third-user practicality, S6).
- The headless compositor renders and composites at full portrait 4K on the GPU but does not scan
  out, so S5 figures exclude display scan-out and any HDMI bandwidth limit.
- `plugin-stub.cjs` measures the floor cost of a utility process, not any real plugin.
- `app.getGPUInfo()` reported the Radeon as "active" on the ThinkPad E560 while Chromium's GPU
  process only opened the Intel render node; check `/proc/<pid>/fd` for ground truth.
