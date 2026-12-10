# Spike S3: Fullscreen Inside a Web Widget

**Result: pass** on the laptop and the reference panel under sway: local video, Excalidraw and
YouTube stay within their widget bounds in HTML fullscreen, with and without an intercept.

## Results

| View        | Fullscreen element     | View bounds changed | Escaped the widget |
| ----------- | ---------------------- | ------------------- | ------------------ |
| Local video | `VIDEO`                | No                  | No                 |
| Excalidraw  | `HTML`                 | No                  | No                 |
| YouTube     | `HTML` (player button) | No                  | No                 |

- Electron does not resize a `WebContentsView` that enters HTML fullscreen: the element fills the
  view's own viewport.
- Electron also applies fullscreen to the owning window. In a kiosk the window is already
  fullscreen; in the windowed development shell it would change, so the shell handles
  `enter-html-full-screen` and keeps the window as it is.
- Inside fullscreen, `screen.width`/`height` report the whole display, not the widget. Players that
  size from `screen` could misjudge; YouTube and Excalidraw did not.
- YouTube's UK cookie choice appears as a modal on `www.youtube.com`, inside the plugin's scope.

## Decision

No bounds intercept is needed; keep an `enter-html-full-screen` handler that re-asserts the
widget's bounds, as a guard for the windowed shell and future Electron releases. Re-run the probe
on each Electron major upgrade.
