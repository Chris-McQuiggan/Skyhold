# Spike S1: Two People Touching and Typing in Two Web Views at Once

**Result: pass** on the reference panel under sway (18 of 18 checks) and on a laptop screen. A
third simultaneous user works in software; three people at the panel at once is untried.

## Question

Can two people, one in the adult zone and one in the shared zone, touch and type in two separate
web views at once, with independent input and keyboards and no focus stealing?

## Method

The [probe](../../apps/shell/probes/m0-spikes/README.md) (`tools/run.sh s1 --mode vt`) creates a
kernel multi-touch device with `vtouch.py`, so events take the panel's path: kernel, libinput,
compositor, Chromium, then the view under each finger. One `BaseWindow` holds three stacked
`WebContentsView`s, each in its own partition, sandboxed. It runs two fingers in two views, a held
finger while others tap two more views, three simultaneous drags, and two and three people typing
while another view is touched, with text injected from the main process by
`webContents.insertText` and by `sendInputEvent` `char` events.

## Results

| Check                                                   | Result                                  |
| ------------------------------------------------------- | --------------------------------------- |
| Two fingers in two views                                | Pass: each view saw only its own finger |
| Finger held in one view while others tap two more views | Pass, no `pointercancel`                |
| Three simultaneous drags                                | Pass                                    |
| Two and three people typing, `insertText`               | Pass: every string intact               |
| Two and three people typing, `sendInputEvent` `char`    | Pass                                    |

- Each view sees its own finger as a **primary** pointer, so views run independent touch sequences.
- Focus moved between views constantly, and `document.hasFocus()` was false while text arrived:
  injected text reaches each view's focused field regardless, so typing does not depend on browser
  focus (design 4.2).
- Chromium delivers at most one `pointermove` per frame; the panel ran at 30 Hz. Electron's
  `Display.displayFrequency` reports 60 Hz under sway regardless, so tests measure the page's frame
  rate with `requestAnimationFrame`.
- `PointerEvent.width`/`height` pass through from the device.

## Decision

T3 views with main-process text injection: `insertText` for committed text (including composed
characters), `sendInputEvent` for editing keys.
