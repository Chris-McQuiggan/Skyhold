# Spike S2: Layering Over Web Views

**Result: pass** on the laptop and the reference panel under sway. Superseded in the shell by
hiding web views under renderer overlays ([ADR-033](../adr/ADR-033-web-widget-views.md)); the
findings below still apply if a separate overlay view is ever needed.

## Question

Does a transparent top view reliably cover web views for toasts, interrupts and wipe mode,
including over hardware-decoded video?

## Results

| Check                                                      | Result |
| ---------------------------------------------------------- | ------ |
| Idle transparent overlay leaves the views visible          | Pass   |
| Toast strip stays above a playing hardware-decoded video   | Pass   |
| Wipe cover tints every view, the video included            | Pass   |
| Wipe mode swallows all touches                             | Pass   |
| Touches outside a toast-sized overlay reach the view below | Pass   |
| Hidden overlay passes touches through                      | Pass   |
| Re-adding the overlay puts it back on top                  | Pass   |

Two behaviours any overlay view must handle:

1. **A visible transparent overlay captures input even where it draws nothing.** Views do not pass
   input through transparent pixels, so an idle overlay must be hidden or sized to its content.
2. **A view added after the overlay lands above it.** The shell must re-add the overlay
   (`contentView.addChildView`) after every view change.

With VA-API decode, Chromium composited video itself rather than promoting it to a hardware plane,
so the overlay stayed above it.
