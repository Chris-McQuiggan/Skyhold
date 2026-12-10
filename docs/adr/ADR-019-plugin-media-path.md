# ADR-019: Plugin Media Path

## Status

Accepted

Date: 2026-11-22

## Context

Plugins fetch images, audio, video and timed text the renderer must play: Immich photos and video,
Home Assistant camera stills, Mealie and Music Assistant artwork, DLNA casts, Jellyfin and
Audiobookshelf streams.

- **Credentials stay in the plugin** (ADR-012, ADR-014). Provider URLs that need them, or embed
  short-lived tokens, must not reach the renderer.
- **The renderer is locked down:** its CSP allows media only from `'self'`
  ([`apps/ui/index.html`](../../apps/ui/index.html)).
- **The SDK boundary carries JSON** over a message port (ADR-012). Base64 costs a third more and
  cannot stream.
- **Video needs byte ranges** (`206 Partial Content`) for seeking.
- **The core is Electron-free** (design 3.2).

## Decision

### URL shape

Consumers receive media as page-relative URLs, `/_media/<instanceId>/<ref>`, where `<ref>` is an
opaque `MediaRef` chosen by the provider (`[A-Za-z0-9._~:-]{1,256}`, never a URL or credential).
The core rewrites refs in validated capability data and query results (ADR-020) into these URLs.
They resolve under the page's own origin (`skyhold://ui` in the shell, the dev server under
`pnpm dev:ui`), so `img-src 'self'` and `media-src 'self'` cover them.

### Serving

1. **Shell:** the `skyhold` scheme handler (ADR-016, with the `stream` privilege) routes
   `/_media/` to the core's media service, passing the method and `Range`, and returns a streaming
   `Response`.
2. **Core** ([`MediaService`](../../packages/core/src/plugins/media.ts)): checks that the instance
   is running and issued the ref in validated data (the latest 50 000 refs per instance), forwards
   the request to the plugin, relays the response and enforces the limits. Electron-free interface.
3. **Plugin** ([`media.ts`](../../packages/sdk/src/media.ts)): `serveMedia(handler)` receives the
   ref, method and range, and returns a content type, optional size, caching hints and the bytes.
   The plugin fetches with its own credentials and may answer from its disk cache; `hello` reports
   `media: true`.

### Transport

A second message port per instance carries media frames, so the JSON-RPC port stays JSON-only:
`request`, `cancel` and credit from the core; `head`, `chunk`, `end` and `error` from the plugin.
The core grants credit (initially 8 chunks) as the consumer reads. The in-process test host uses an
in-memory pair.

### Limits

| Limit                            | Default                                                                                                                                                          |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content types                    | `image/jpeg`, `png`, `webp`, `avif`, `gif`; `video/mp4`, `webm`; `audio/mpeg`, `mp4`, `aac`, `flac`, `x-flac`, `ogg`, `opus`, `wav`, `x-wav`, `webm`; `text/vtt` |
| Size of a non-range response     | 32 MiB; larger audio and video must use ranges or be unbounded                                                                                                   |
| Chunk size                       | 256 KiB                                                                                                                                                          |
| Requests awaiting a first answer | 8 per instance; further requests queue                                                                                                                           |
| Data buffered per stream         | The credit: at most 8 chunks (2 MiB)                                                                                                                             |
| Time to `head`                   | 15 s, then `504`                                                                                                                                                 |
| Plugin idle                      | 30 s without a chunk while the plugin holds unused credit                                                                                                        |
| Unbounded responses              | Audio and video only; `cast-target` instances, or the `media:unbounded` grant; at most 4 open per instance                                                       |
| Text tracks                      | `text/vtt` only, at most 2 MiB, sized, not ranged, body must start with `WEBVTT`                                                                                 |

The concurrency limit counts requests before their `head`, because that is where a plugin does
upstream work; open streams cost only their credit. Counting open streams would starve thumbnails
behind paused videos. The idle timeout runs only while the plugin owes data, so a paused consumer
never times out its own stream.

A violation ends that response with an error and is logged (ref and status only). It never
affects the plugin's health; the plugin reports `degraded` itself.

### Unbounded responses

Live streams (radio, Music Assistant flow mode) and on-the-fly transcodes have no end or size. A
plugin may mark a `head` `unbounded`: `200`, no size, `Accept-Ranges: none`, a `Range` request gets
the whole stream, exempt only from the 32 MiB cap, `Cache-Control: no-store`. A source with a size
but no ranges is served this way too. Seeking is the provider's business (a new ref at the new
position). Only `cast-target` instances, or instances given `media:unbounded` in their host
`grants`, may send one; others get `invalid-response`.

### Text tracks

Capabilities with audio or video may give text tracks: a media ref with a `kind` (`subtitles`,
`captions`, `descriptions`, `chapters`), language, label and default flag
([`VideoTextTrack`](../../packages/sdk/src/video.ts)). Providers convert text formats to WebVTT or
offer none; image-based tracks are drawn into the video or not offered. The core checks the
`WEBVTT` header and sends `text/vtt; charset=utf-8` with `nosniff`. The renderer loads tracks only
as `<track>` elements, so cue markup never enters the DOM.

### Status and caching

`Cache-Control: private` with the plugin's `maxAge` hint (default 1 hour). Unknown or expired refs
give `404`, a stopped instance `503`, a provider failure `502`; consumers show a placeholder.

Out of scope: adaptive streaming (HLS, DASH) and WebRTC. Under `pnpm dev:ui` there are no media
providers, so `/_media/` URLs give `404`.

## Consequences

### Benefits

- Credentials and provider URLs never reach the renderer; the CSP stays `'self'`-only.
- One mechanism for every plugin's images, audio, video and subtitles, with ranges for seeking.
- Consumers use plain `<img>`, `<audio>`, `<video>` and `<track>` elements.

### Costs

- Every byte crosses two process boundaries; Pi 5 throughput is not yet measured.
- Code in three places (shell, core, SDK), each tested for limits, cancellation and ranges.
- Unbounded responses cannot be seeked by the media element.

## Alternatives Considered

### Base64 in JSON-RPC results

A third larger, copied at every hop, held in memory, cannot stream.

### A local HTTP proxy

Opens a port other local processes can reach and needs its own access control.

### The renderer calling providers directly

Needs credentials in the renderer and each provider host in the CSP.

### A separate streaming path for cast targets

A second mechanism with the same security needs, for no gain.
