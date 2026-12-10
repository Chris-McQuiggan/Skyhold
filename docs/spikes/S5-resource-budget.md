# Spike S5: Resource Budget

**Result: pass** on the x86 reference host with the panel, for H.264 at 1080p and 4K and VP9 at
1080p. 4K VP9 fails on this GPU, so web video is capped at 1080p
([ADR-010](../adr/ADR-010-web-widget-content-policy.md)). The Pi 5 run is pending and
non-blocking ([design 13](../skyhold.md#13-hardware-qualification)).

## Question

Three live web views plus one playing video on the portrait 4K display, with about six plugin
utility processes running: does it play smoothly, and what does each process cost?

## Host

A 2016-class laptop: Core i5-6200U (2 cores, 4 threads), Intel HD Graphics 520 (VA-API: H.264 and
HEVC only, no VP9 or AV1), 7.6 GB RAM, Debian 13, Electron 45.2.3. Its HDMI 1.4 port drives the
panel at 3840x2160, 30 Hz at most.

## Results

Headless portrait 4K output (composited, not scanned out); CPU is a share of the whole machine:

| Video                        | Decoder (hardware?) | Dropped frames | Video fps (of 30) | UI frame rate | Machine CPU | Total PSS |
| ---------------------------- | ------------------- | -------------- | ----------------- | ------------- | ----------- | --------- |
| H.264 1080p                  | VA-API (yes)        | 2.4 %          | 30.0              | 58            | 69 %        | 663 MB    |
| H.264 1080p, forced software | FFmpeg (no)         | 9.6 %          | 29.5              | 48            | 92 %        | 710 MB    |
| H.264 2160p                  | VA-API (yes)        | 2.8 %          | 29.9              | 57            | 63 %        | 704 MB    |
| H.264 2160p, forced software | FFmpeg (no)         | 28.6 %         | 23.5              | 38            | 98 %        | 1016 MB   |
| VP9 1080p                    | libvpx (no)         | 2.5–4 %        | 29.8              | 56–58         | 69–73 %     | 700 MB    |
| VP9 2160p                    | libvpx (no)         | 14–17 %        | 18.1–18.3         | 47–48         | 94 %        | 880 MB    |

On the panel under sway, scanned out at 30 Hz:

| Video       | Decoder (hardware?) | Dropped frames | Video fps (of 30) | UI frame rate | Machine CPU | Total PSS |
| ----------- | ------------------- | -------------- | ----------------- | ------------- | ----------- | --------- |
| H.264 1080p | VA-API (yes)        | 1.9 %          | 29.9              | 30            | 46 %        | 885 MB    |
| H.264 2160p | VA-API (yes)        | 2.4 %          | 29.9              | 29            | 61 %        | 1089 MB   |
| VP9 1080p   | libvpx (no)         | 4.7 %          | 29.7              | 30            | 60 %        | 691 MB    |

Per process (PSS, H.264 2160p, hardware decode): renderers 15–130 MB each (355 MB for six);
plugin utility processes about 27 MB each at rest (158 MB for six); browser 84 MB; GPU 76 MB
(140 MB with 4K VP9); network service 31 MB. About 0.7–1.1 GB in total against 7.6 GB.

- The UI runs at the output's refresh rate; 60 Hz needs an HDMI 2.0 host.
- The GPU process uses about one CPU thread to composite portrait 4K while two views animate; a
  mostly static hub costs less.
- `app.getGPUInfo()` may label an unused discrete GPU "active"; check `/proc/<pid>/fd` for the
  render node actually opened.
