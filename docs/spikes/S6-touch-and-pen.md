# Spike S6: Touch and Pen

**Result: pass under sway; fail under cage**, which passes no pen input
([ADR-027](../adr/ADR-027-sway-kiosk-compositor.md) adopts sway). Touch, output mapping, pen and
eraser work in the probe page and in Excalidraw on the reference panel.

## Question

Calibration and output mapping to the panel (including with a laptop's built-in screen present);
pen eraser end visible to Pointer Events and Excalidraw; whether the panel reports contact size
for palm rejection; whether a cloth registers as contacts; simultaneous pens and touches.

## The panel's input devices

The touch sensor is a FlatFrog device, `25b5:00e5`, over USB (from its HID report descriptors):

| Interface      | evdev nodes            | What it reports                                                                                |
| -------------- | ---------------------- | ---------------------------------------------------------------------------------------------- |
| Touch          | one, touchscreen       | Up to 20 contacts: tip, in-range, contact ID, X, Y. 1209 by 680 mm                             |
| Pen            | six, tablet ("Stylus") | Six pens: tip, in-range, eraser, invert, serial, X, Y, width, height, azimuth. **No pressure** |
| Absolute mouse | one                    | Fallback for hosts without multi-touch; silent in multi-touch mode                             |

- **No contact size for fingers:** Chromium reports default `width`/`height` and `pressure` 0.5.
  Palm and cloth rejection cannot use contact size.
- **No pen pressure:** `pressure` is 0 while down (Excalidraw simulates pressure only at 0.5, so
  strokes may be minimum width). Pen width, height and azimuth are not mapped to evdev.
- **Eraser:** reported as `pen` with `button` 5, `buttons` 32.

## Results

- **Output mapping under sway:** `map_to_output` applies the output transform to touch and pen, so
  no calibration matrix is needed; taps land under the contact across the panel. sway counts
  transforms clockwise (sway `90` is wl_output `270`). With the laptop's screen turned off in the
  session, nothing more is needed. (Under cage, touch ignored the transform and needed a libinput
  calibration matrix in a udev rule.)
- **Pen and eraser under sway:** both reach the page; Excalidraw draws and erases with the pen. A
  finger then pans rather than draws, because Excalidraw switches to pen mode on first seeing a pen.
- **Contacts:** ten fingers gave ten contacts; libinput sees all 20.
- **Palm and cloth:** neither registers any contact, consistent with the panel's built-in palm
  rejection. Wipe mode cannot rely on seeing the cloth.
- **Move rate:** the panel samples at about 150 Hz, but Chromium delivers one `pointermove` per
  frame (30 a second at 30 Hz). `getCoalescedEvents()` recovers 100–150 samples a second, so native
  drawing uses it.

### Several pens and many touches

| Case                   | Panel and libinput                                     | Chromium (`PointerEvent`)        |
| ---------------------- | ------------------------------------------------------ | -------------------------------- |
| Two pens at once       | Yes: each pen is its own tablet device with its serial | One pen at a time                |
| Many fingers           | 20 contacts                                            | 16 at once, each its own pointer |
| Pen and finger at once | No touch events while a pen is down                    | None                             |

- sway drives every tablet tool through the seat's single cursor: the second pen gets
  `proximity_in` only when the first lifts. Chromium binds one `wl_seat`, so per-pen seats would not
  help. Two simultaneous pens need input that bypasses the Wayland tablet path.
- Chromium's `MotionEvent` handles at most 16 touch points.
- The panel itself suppresses touch while a pen is down.

These limits are v1's known limitation (design 7.3).

## Decision

sway with touch and pen mapped to the panel output; the `linux-kiosk` session generates the
configuration. `touch.applyCalibration` is for offset correction only, not rotation.
