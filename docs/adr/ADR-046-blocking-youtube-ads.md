# ADR-046: Blocking YouTube's In-Video Ads

## Status

Proposed

Date: 2026-12-27

Adds to [ADR-010](ADR-010-web-widget-content-policy.md), whose decision to use the Ghostery engine
for ad and tracker blocking stands.

## Context

ADR-010 plans ad and tracker blocking for v2 and expects it not to remove YouTube's in-video ads
reliably. Those ads come from the same servers as the video, so blocking by address cannot separate
them.

uBlock Origin and Brave remove them another way: a script in the page takes the ad schedule out of
YouTube's data before its player reads it. A prototype showed that this works in the hub's Electron
version, with no ads in any video tried. In exchange, many videos started several seconds late.
Browser extensions, including uBlock Origin itself, do not work in Electron.

The method depends on YouTube's page, which changes often, and may breach YouTube's terms.

## Decision

- **Use uBlock Origin's lists and scripts through the Ghostery engine** to remove the ads, rather
  than an extension or a script of our own. One engine serves every web widget.
- **The shell runs the scripts, before the page's own code.** They ship with a Skyhold release and
  are reviewed with it. Plugins still run no code in web pages.
- **Lists are data and may be updated online**, from fixed sources, when the administrator turns
  that on. Scripts are never downloaded.
- **Removing YouTube's ads has its own switch on each YouTube instance**, off until the
  administrator turns it on, with a plain warning about YouTube's terms and the late start.
- **Blocking never stops a widget from working.** When it fails, the page loads with its ads and
  the administrator is told.

The [design document](../architecture/ad-blocking.md) has the measurements and the details.

## Consequences

### Benefits

- Removes ads that blocking by address cannot, for children's viewing above all.
- The upkeep is shared with a large, active project.

### Costs

- A silent wait often replaces the ad.
- It will stop working from time to time until the lists catch up, and lists that come only with
  releases will be behind.
- The shell runs more of other people's code inside pages, some of them signed in.
- The account that is signed in carries the risk of breaching YouTube's terms.

## Alternatives Considered

### A short script of our own

Worked as well in the prototype and is far smaller. But every change YouTube makes would need a
Skyhold release. It remains the fallback if the engine proves too heavy.

### Mute and cover the ads

Leaves the ads playing, so it is the least likely to breach YouTube's terms, and needs no lists. It
does not remove them, and depends on the page just as much.

### Loading a browser extension

uBlock Origin fails to start in Electron, and Electron does not aim to support extensions from the
store.

### YouTube Premium only

The dependable answer, at a monthly price. It stays the recommendation in the settings.
