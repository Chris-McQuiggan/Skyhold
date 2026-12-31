# Ad and tracker blocking

The design for blocking ads and trackers in web widgets, planned for v2
([ADR-010](../adr/ADR-010-web-widget-content-policy.md)). The proposed decisions are in
[ADR-046](../adr/ADR-046-blocking-youtube-ads.md).

**Status: draft, awaiting approval. Nothing here is built.** The findings come from a prototype
outside the repository.

## What has to be blocked

| Kind                                                  | How it arrives                                                                         | What stops it                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Ordinary ads and trackers                             | Requests to ad and tracking hosts                                                      | Cancelling the request                                        |
| Page elements, such as banners and sponsored listings | Part of the page                                                                       | Hiding rules                                                  |
| YouTube's in-video ads                                | From the same servers as the video, on a schedule in the data YouTube gives its player | Removing the schedule before the player reads it, in the page |

Blocking by address cannot stop the last kind: refusing those servers would refuse the video too.
uBlock Origin and Brave both run small scripts in the page before its own code, which remove the
ad schedule.

## What was tried

On 2026-12-27, with Electron 45.2.3 (Chromium 156) on a development machine, signed out, on
YouTube's desktop site. Each video was watched for 12 to 45 seconds.

| Method                                              | Videos opened | With ads | Started 5 s or more late |
| --------------------------------------------------- | ------------- | -------- | ------------------------ |
| No blocking                                         | 13            | 4        | 0 of the 9 without ads   |
| A short script of our own that removes the schedule | 14            | 0        | 9, two of them over 14 s |
| Ghostery engine with uBlock Origin's lists          | 4             | 0        | 4, two of them over 14 s |

Moving to another video inside the page was also free of ads with both methods. With the Ghostery
engine blocking addresses only, one such move showed 13.5 seconds of ads. YouTube never showed its
"ad blockers are not allowed" message.

**The late start.** With the ads gone, YouTube often holds the video back before it starts, for
about as long as a short ad. uBlock Origin's lists have rules aimed at this, but it still happened
with them. So a viewer gets a silent wait in place of the ad. It varies: videos that had not started
within 14 seconds in one run started after 2 to 6 seconds in others.

These are small samples from one machine on one day, and YouTube changes often. They show that the
method works, not how well it will keep working.

### Extensions do not work

- **uBlock Origin 1.78.2** loads in Electron 45.2.3, then fails while starting because Electron has
  no browser toolbar, and blocks nothing. It uses Manifest V2, which Chromium is removing.
- **Manifest V3 blocking rules** (which uBlock Origin Lite uses) are accepted and ignored.
- Brave's engine cannot be embedded ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)).

## Proposed design

```text
filter lists (data) ─┐
                     ├─ build ─▶ compiled engine ─▶ shell main process
page scripts (code) ─┘                               │        │
                                      cancel request ◀┘        └▶ rules and scripts for this page
                                      (webRequest)                (preload, before the page's code)
```

- **Engine:** `@ghostery/adblocker`, approved in the
  [dependency register](../dependencies.yml), in the shell. Building it from five lists took about
  0.6 seconds and gave 3.2 MB, so it is compiled at build time and loaded once for all widgets.
- **Requests:** matched in each session's existing `webRequest` set-up, together with the
  navigation policy. Main-frame navigation is never cancelled by a list.
- **Page scripts:** given to the page by the shell's sandboxed preload, before the page's own code
  runs. Each script runs in its own function scope. Without that they overwrite each other's
  helpers and the page hangs.
- **Failure:** a list that cannot be read, or an engine that fails, leaves the widget working
  without blocking, with a health item for the administrator (design 9). An error while matching
  lets the request through.
- **Media:** no change to [the media bridge](../adr/ADR-022-one-audible-source-and-web-media-bridge.md),
  because removed ads never play. The frame should show that a held-back video is loading.

### Settings

| Setting                 | Where                        | Proposed default                                            |
| ----------------------- | ---------------------------- | ----------------------------------------------------------- |
| Block ads and trackers  | Each web widget instance     | On ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)) |
| Remove YouTube's ads    | Each YouTube instance        | See [the open questions](#open-questions)                   |
| Update the lists online | The hub, for the whole panel | Off                                                         |

### Keeping the lists current

YouTube changes its player often, and uBlock Origin's volunteers answer within days. Lists that
only change with a Skyhold release will fall behind. With online updates on, the hub fetches the
lists daily and keeps the last ones that worked.

Only lists are fetched, never code: a list can choose among the scripts that came with the release
and give them values. Some of those scripts can rewrite what a page sends and receives, so a
hostile list could still do harm on a signed-in page. That is why updates are off by default, and
why the sources are fixed rather than typed in.

## Licences

The lists and scripts are data and code from other projects, registered like any other
([design 11](../skyhold.md)):

| What                              | Licence                         |
| --------------------------------- | ------------------------------- |
| `@ghostery/adblocker`             | MPL-2.0                         |
| uBlock Origin's lists and scripts | GPL-3.0                         |
| EasyList                          | GPL-3.0 or CC BY-SA 3.0, either |

GPL-3.0 material may be combined with Skyhold's AGPL-3.0-or-later code. It would rule out a
proprietary edition that ships it. Confirm each licence at its source before adding it to the
register.

## YouTube's terms

Removing ads may breach YouTube's terms of service. YouTube could respond with its warning message,
by refusing playback, or by acting on the account that is signed in. YouTube Premium, which also
covers YouTube Kids, stays the dependable option, and the setting says so.

## Not checked

- Signed-in accounts, which may be treated differently.
- YouTube Kids. uBlock Origin's lists name `youtubekids.com` in the same rules.
- Live streams, long videos with ads part-way through, and Shorts.
- The Raspberry Pi 5, for the engine's memory use and matching time.
- Whether blocking breaks sign-in to Google or any other web widget.

## Open questions

1. **YouTube's default.** The [YouTube plugin's decision D7](../plugins/youtube.md) has blocking on
   by default. Now that it can remove in-video ads, on a signed-in account, should that part be
   off until the administrator turns it on? Recommended: yes.
2. **Kids TV.** Should it follow the same switch, or have it on from the start? A child's widget is
   where ads matter most, and it can be used signed out.
3. **When.** Ad blocking is v2. Should it move into v1?

## Building it

1. The engine, compiled lists, request blocking and the per-instance switch, with the register
   entries.
2. Hiding rules and page scripts through the preload, with a test page that has its own ad
   schedule. CI never contacts YouTube.
3. Online list updates.
4. Qualification checks on the hub: signed-in YouTube, YouTube Kids, Google sign-in, and every
   other web widget with blocking on.
