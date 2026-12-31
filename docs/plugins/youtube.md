# YouTube Plugin

The canonical requirements are in [the design](../skyhold.md#52-instances-and-accounts); this
document adds provider-specific detail. Keep shared capability contracts provider-neutral; put
only this provider's behaviour here.

## Purpose

Video for the family on the hub, with separate experiences for adults and children:

- **YouTube** for each adult, signed in to their own Google account in their own instance, so
  subscriptions, history and recommendations stay theirs;
- **Kids TV**, YouTube Kids for the children, locked so it cannot reach the full YouTube site or
  anywhere else.

A household adds one `youtube` instance per adult account and as many `youtube-kids` instances as
it wants (design 5.2); setup offers one of each to start.
Anyone may open any instance. The plugin is a pure T3 web widget (design 4.2): it has no code
entry and no utility process ([ADR-012](../adr/ADR-012-plugin-hosting.md)). The shell hosts each
instance in its own `WebContentsView` and `persist:<instanceId>` partition under the web widget
content policy ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)). Everything this document
asks of the shell (navigation scope, fullscreen scoping, hold, resume, media position) is generic
T3 behaviour; this plugin supplies only YouTube's declarations.

## Status

Built (v1), as a declarative plugin; checked against the real sites on the reference hub
([v1 checklist](../qualification/v1.md#youtube-and-kids-tv)). D5 and D6
are recorded in [ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md) (one audible
source, across every source), D4 in
[ADR-014](../adr/ADR-014-credential-storage.md#web-widget-sessions). D3 allows a mobile site only
where a declaration offers one ([ADR-033](../adr/ADR-033-web-widget-views.md)); neither YouTube
declaration does. D7 (ad blocking) is v2 ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)).

| #   | Decision                                                                                                      | Decision (approved)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | One plugin or two for adults and kids                                                                         | One plugin with two web widget declarations, `youtube` and `youtube-kids`, each with its own fixed `locked` scope. An instance is created from one declaration and cannot switch, so a kids' instance can never be widened to youtube.com from its settings except by explicitly adding origins (ADR-010)                                                                                                                                                                                                                    |
| D2  | What the kids' experience is                                                                                  | YouTube Kids on the web ([youtubekids.com](https://www.youtubekids.com/)), not youtube.com with a supervised Google account. It is built for children, its parent settings sit behind its own lock, and its origin is separate from youtube.com, so the scope keeps children out of the full site. Content level and search are set per profile by a parent ([Kids profiles](#kids-profiles))                                                                                                                                |
| D3  | What happens if Google refuses sign-in from Electron (spike S4)                                               | Never change the user agent or hide Electron to get past it: that breaches Google's secure-browser policy and can break without notice. Fall back to signed out: YouTube Kids works without sign-in (with a content level chosen on setup), and adult instances work with no history or subscriptions. Cookie import or other routes come back as a separate proposal only if S4 fails and signed-out use is not good enough                                                                                                 |
| D4  | Signed-in partitions hold Google session cookies, as sensitive as a password. How are they protected?         | Treat them as credential material: Electron's cookie encryption on where a desktop keyring exists, file permissions as for the rest of the app data directory elsewhere, and web widget partitions left out of backups, so a restore needs each account signed in again ([ADR-014](../adr/ADR-014-credential-storage.md#web-widget-sessions))                                                                                                                                                                                |
| D5  | How a playing YouTube video joins the hub's media session, so the doorbell pauses it and Now playing shows it | A generic T3 media bridge in the shell, not YouTube code: the shell reads the page's Media Session metadata and the playing `<video>` state from an isolated world, and pauses and resumes it for interrupts. Applies to every T3 video widget (Jellyfin too) ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md))                                                                                                                                                                                         |
| D6  | Two videos at once (for example Kids TV in the shared band and an adult's YouTube above)                      | One audible source at a time across all hub media (web widgets, Immich and other native video, DLNA casts); any number may play muted. A source starting with sound pauses the one that had it, newest wins, and the paused widget shows why ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md))                                                                                                                                                                                                          |
| D7  | Ad blocking                                                                                                   | On by default for both declarations, as ADR-010 requires, with the per-instance switch. ADR-010 records that it does not reliably remove YouTube in-stream ads and may conflict with YouTube's terms; YouTube Premium (which covers YouTube Kids) is the dependable option, and settings say so                                                                                                                                                                                                                              |
| D8  | Highest video quality on the hub                                                                              | Cap playback at 1080p on every host. The panel is portrait, so a widget is at most the panel's width and 1080p is enough, and neither the laptop nor the Pi 5 can decode VP9 or AV1 in hardware: 4K VP9 dropped one frame in six on the laptop ([S5](../spikes/S5-resource-budget.md)). The mechanism (for example declining resolutions above 1080 in `MediaSource.isTypeSupported` in the YouTube view) is chosen when the plugin is built; anything that needs a preload in the view must stay within ADR-010 or amend it |

## Manifest summary

| Field             | Value                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------- |
| Kinds             | `webwidget`                                                                             |
| Provides          | None                                                                                    |
| Consumes          | None                                                                                    |
| Command requests  | None                                                                                    |
| Network           | The declared YouTube or YouTube Kids origins and Google sign-in (see [Scopes](#scopes)) |
| Storage           | None of its own. The shell keeps each instance's partition (cookies and site data)      |
| Runtime libraries | None. Ad blocking (v2) is the shell's `@ghostery/adblocker` (ADR-010)                   |

There is no `entry`: a web widget runs no plugin code. The manifest holds the two widget
declarations, their scopes, their resume and hold behaviour and their instance settings schema.

### Declarations

| Field                 | `youtube`                                                                           | `youtube-kids`                                                   |
| --------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Default name and icon | YouTube                                                                             | Kids TV                                                          |
| Start URL             | `https://www.youtube.com/`                                                          | `https://www.youtubekids.com/`                                   |
| Scope                 | `locked`, [YouTube origins](#scopes)                                                | `locked`, [YouTube Kids origins](#scopes)                        |
| Resume window         | 24 hours, page and playback position (design 4.2)                                   | 24 hours, page and playback position                             |
| Hold                  | While playing (the shell's T3 default); not merely while open                       | While playing                                                    |
| Media position        | URL parameter `t` (seconds) on `/watch` pages                                       | `t` on `/watch`; whether YouTube Kids honours it is unchecked    |
| Next video            | Its own key, `Shift+N` ([ADR-050](../adr/ADR-050-reading-web-app-results.md))       | None: it cannot be skipped from outside the page                 |
| Searching by voice    | Opens on what is searched for, and plays what is found ([how](#searching-by-voice)) | None: see [the Seneschal plugin](seneschal.md#searching-youtube) |
| Pop-ups, downloads    | Denied (ADR-010 default)                                                            | Denied                                                           |
| Device permissions    | None requested; all denied by default                                               | None requested                                                   |
| Fullscreen            | Scoped to the widget's bounds (design 4.2, spike S3)                                | Scoped to the widget's bounds                                    |

### Scopes

Main-frame destinations only; video, images and scripts load as subresources and are not limited
by scope, only by ad and tracker blocking. The lists, which include the sign-in and consent flows
([S4](../spikes/S4-youtube-sign-in.md)):

- **`youtube`:** `https://www.youtube.com`, `https://youtube.com`, `https://m.youtube.com`
  (redirect only; the shell keeps the desktop site), `https://youtu.be` (short links),
  `https://consent.youtube.com` (cookie consent in the UK and EU), `https://accounts.google.com`,
  `https://accounts.youtube.com`, and any country Google domains the sign-in flow redirects
  through.
- **`youtube-kids`:** `https://www.youtubekids.com`, `https://consent.youtube.com`,
  `https://accounts.google.com`, `https://accounts.youtube.com`, and the same sign-in redirects.
  `www.youtube.com` is deliberately absent: a link that leaves YouTube Kids is blocked with the
  widget's blocked-host message.

YouTube Music, YouTube Studio and external links in video descriptions are outside both scopes
and are blocked. Scope works on origins, so it cannot hide parts of youtube.com such as Shorts;
that is YouTube's account setting, not the hub's.

## User experience

### YouTube (adults)

- Each adult's instance appears in **Apps** and can be pinned to the launcher under its instance
  name (for example "Sam's YouTube"). Opening it follows the normal placement rules (design 4.2).
- The page is YouTube's own desktop site, signed in to that adult's account. Search uses the
  frame's on-screen keyboard, injected into the view (design 4.2, spike S1), or
  [a voice assistant](seneschal.md#searching-youtube).
- Fullscreen in the player fills the widget, not the panel; **Expand** grows the widget itself.
- **Start over** returns to the start URL; the frame's controls stay at the bottom of the widget.
- A per-instance zoom setting suits the page to the portrait panel and the widget's band height.

### Kids TV (YouTube Kids)

- Each instance appears in **Apps** as **Kids TV** with a picture icon that a child who cannot
  read can recognise. It is not pinned automatically: its app id depends on the instance
  (`web-<instanceId>-youtube-kids`), so a parent pins it to the launcher from the panel's
  **Settings › Dock**. It is meant to be opened into the shared band, within a child's reach; when
  the adult zone is empty it grows into it (design 4.2).
- Children use YouTube Kids' own touch interface. Its parent area is behind YouTube Kids' own lock
  (a sum or a parent passcode), and profile settings need the parent's account password.
- The hub adds no filtering of its own: what children can watch is the content level, search
  setting, blocked videos and channels and, where available, approved content that a parent sets
  in YouTube Kids. These are YouTube's controls and live in the parent's Google account.
- Nothing in the kids' instance can reach youtube.com or any other site.

#### Kids profiles

YouTube Kids works two ways ([YouTube Kids on the web](https://support.google.com/youtubekids/answer/9406390),
[profile settings](https://support.google.com/youtubekids/answer/7554371)):

- **Signed in (recommended):** a parent signs in once, in the instance's partition, and creates up
  to eight child profiles inside the parent's Google account, each with a content level and search
  on or off. Children pick their profile. The **Approve content yourself** level is set from the
  YouTube Kids mobile app; spike S4 checks that it applies on the web as well.
- **Signed out:** the parent confirms their age and picks a content level on setup. No profiles or
  approvals. This is the fallback if sign-in from Electron is refused (D3).

Recommended setup, shown in the instance's settings: sign in with a parent account, create a
profile per child with search off for younger children, and set a custom passcode instead of the
default sum.

### Holding, resuming and media

- A playing video holds the view, so the hub does not return to the ambient view mid-film, and
  the display neither dims nor turns off while it plays, whatever the presence sensor says
  (design 4.7). A paused or idle YouTube page does not hold it;
  the periods then count from when it stopped. Taps and keys in the page count as touch.
- Minimised or replaced while a video plays, it keeps playing in the background. Now playing and
  the dock show it, with play, pause, stop and next, and tapping it opens the app again
  ([ADR-033](../adr/ADR-033-web-widget-views.md),
  accepted). Its view ends 10 minutes after a pause, or at once on Stop or Close.
- Minimised or replaced, an instance is kept for 24 hours with its page and playback position, and
  resumes there, signed in. The snapshot is the URL with `t` set to the position; it never holds
  cookies or account data (design 4.2).
- A playing video appears in the hub's media session through the shell's media bridge (D5,
  ADR-022): Now playing shows its title, channel and artwork as the page reports them, and the
  doorbell pauses it and resumes it on dismiss (design 4.4).
- Only one source on the hub has sound at a time (D6, ADR-022). Starting a video with sound pauses
  whatever else had sound, another YouTube instance, an Immich video or music cast to the hub, and
  that widget shows what paused it. Videos playing muted carry on.

## Configuration

Per instance. The plugin stores **no credentials**. Signing in happens inside the page, and the
Google session lives only in the instance's partition (D4).

Required:

- **Site** (`declaration`): `youtube` or `youtube-kids`, chosen when the instance is created and
  fixed after.

Optional:

- **App name** (`name`) and **Icon** (`icon`), shown in Apps and the launcher.
- **Zoom** (`zoom`): 0.25 to 3, default 1.
- **Extra sites** (`extraOrigins`): `https:` origins added to the declaration's locked scope
  (ADR-010). Its description warns that widening a `youtube-kids` scope lets children leave
  YouTube Kids.
- **Use the mobile site** (`mobileSite`): neither declaration offers one, so only `false` is
  accepted.
- Ad and tracker blocking is v2 (D7). Pop-ups, downloads and device permissions stay refused;
  per-instance overrides for them are future work in ADR-010.
- **Sign out and clear site data** clears the partition (ADR-010). It is in the instance's
  **Connection and keys** on the admin remote's Configuration page
  ([ADR-031](../adr/ADR-031-admin-remote.md)).

Signing in happens in the page itself. There is no separate **Sign in** control; one would belong
on the admin remote, never on the display.

Settings are behind the settings PIN when one is set (design 8).

## Integration

- [YouTube](https://www.youtube.com/) and [YouTube Kids](https://www.youtubekids.com/) web
  sites, loaded as they are. There is no YouTube API, key or OAuth client: the plugin does not
  call any Google service itself.
- [YouTube Kids on the web](https://support.google.com/youtubekids/answer/9406390) and
  [YouTube Kids parental controls](https://support.google.com/youtubekids/answer/6172308) for the
  kids' setup and what can be changed on the web.
- Google sign-in in embedded browsers: Google refuses sign-in from some embedded browser
  frameworks ("This browser or app may not be secure"), Electron among those reported. Whether the
  hub's Electron version can sign in is what spike S4 tests; D3 says what happens if it cannot.
- YouTube's [Terms of Service](https://www.youtube.com/t/terms) apply to how the sites are used,
  including ad blocking (D7).

## Failure behaviour

Health states are the core's `ok | degraded | down` ([design 5.4](../skyhold.md#54-protocol-and-supervision)).
A web widget has no plugin process, so the shell reports health from the view.

| State      | Examples                                                                                  | Behaviour                                                                                                                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | No internet; the page fails to load; signed out unexpectedly (session expired or revoked) | The frame shows the page's own error or a "no connection" tile with **Retry**; reloads when the network returns. An unexpected sign-out shows a health notice for that instance; nothing else is affected |
| `down`     | The renderer crashes or hangs (`render-process-gone`, unresponsive)                       | Only that view is replaced by an unavailable tile with **Retry** (design 9); other widgets and instances are untouched                                                                                    |

- A navigation outside the scope is cancelled and shows the blocked-host message (ADR-010). If
  YouTube changes its sign-in flow, sign-in is blocked the same way, which names the origin to add.
- A view discarded to save memory is recreated from its snapshot when resumed; a view playing
  video is never discarded (design 4.2).
- If ad blocking breaks playback, the per-instance switch turns it off for that instance only.

## Implementation notes

Checked with unit tests in the core and the shell, in Electron 45.2.3, and on the hub with the real
sites ([v1 checklist](../qualification/v1.md#youtube-and-kids-tv)). What was tried only on a
development machine says so below.

- **No code:** [`plugins/youtube/package.json`](../../plugins/youtube/package.json) is the whole
  plugin. Its `skyhold.webWidgets` holds the two declarations, and the shell's declarative
  launcher answers `hello` from them without a process
  ([ADR-033](../adr/ADR-033-web-widget-views.md),
  accepted). Test connection and sign-in from the admin remote say "not supported": signing in
  happens in the page.
- **Settings** (per instance, in `config.jsonc` or the admin remote's Configuration page):
  `declaration` (`youtube`, the default, or `youtube-kids`), `name`, `icon`, `zoom` (0.25 to 3,
  default 1 until checked on the panel) and `extraOrigins` (`https:` origins added to the scope).
  An unknown `declaration` shows on the health checklist with the two to choose from.
- **Adding an instance:** the admin remote's Configuration page offers **youtube (YouTube)** and
  **youtube (Kids TV)** as separate choices under **Add an instance**. The new instance starts with
  that `declaration`. Kids TV then appears as its own app.
- **The declaration is fixed (D1).** On its first start an instance's declaration is kept in
  `declarative.json` in its data directory. Settings that later name another (or leave it out,
  which means `youtube`) are refused, and the health checklist says to add a new instance. The
  record outlives the instance's configuration, as its partition does, so a deleted instance's id
  cannot come back as the other kind.
- **Scopes** are exactly the starting lists in [Scopes](#scopes). Spike S4 did not record the
  sign-in flow's origins. An origin a real flow needs shows as blocked and can go in
  `extraOrigins` until the list is updated.
- **Position:** the media bridge reads the seconds played every 3 s, and at once when something starts
  or pauses. The core keeps them as `t` in the snapshot on `/watch`, rewriting it when they move by
  10 s or more, so a resume within 24 hours (including after a restart) starts up to about 10 s early.
- **Next and previous:** next is the following video of a playlist, or else the one YouTube suggests.
  Previous is offered only when the page has just come from another video, and goes back to that one.
  Tried in Electron 45.2.3 while signed out, with the page on screen; not on the hub, and not in the
  background.
- **Searching by voice** has [a section of its own](#searching-by-voice).
- **Hold:** a video the bridge sees playing holds the view, with sound or muted. A paused one, or
  YouTube's home page, does not.
- **D8, 1080p:** the declarations set `maxVideoHeight: 1080`. The shell's fixed preload declines
  larger formats in `MediaSource.isTypeSupported` and `mediaCapabilities.decodingInfo`
  ([ADR-010](../adr/ADR-010-web-widget-content-policy.md),
  accepted). Whether YouTube's player stays within 1080p is to be checked in S5 on the panel.
- **Sign out and clear site data** is in the instance's **Connection and keys** on the admin
  remote's Configuration page ([ADR-031](../adr/ADR-031-admin-remote.md)).
  It empties the instance's partition and starts its apps over at the start page. A Kids TV
  instance stays Kids TV afterwards. Checked in Electron 45.2.3: cookies and local storage are gone
  after clearing.
- **No mobile site:** neither declaration offers one
  ([ADR-033](../adr/ADR-033-web-widget-views.md)).
  `m.youtube.com` loaded when told the hub was a phone, but did not render correctly in the
  widget. YouTube Kids leaves for a "get the app" page on youtube.com.
  An instance with `"mobileSite": true` does not start; `false` is accepted.
- **Width:** YouTube Kids' signed-out welcome flow is 1,002 CSS px wide, so Kids TV declares
  `minWidth: 1010`. In a narrower frame the page is zoomed out to fit instead of scrolling
  sideways ([ADR-033](../adr/ADR-033-web-widget-views.md),
  accepted). Every web widget's frame bar has **Back** and **Forward**.
- **Fullscreen:** YouTube Kids' fullscreen button makes the whole page fullscreen and pins the
  player over it, which left the page's scrollbar beside the video. The shell hides the scrollbar
  of any web widget's page while its root element is fullscreen; it returns afterwards.
- **Icons:** `video` (a screen with a play mark) for YouTube, and `kidsTv` (a screen with a
  smiling face) for Kids TV. Neither is YouTube's logo.

- **Health:** a page that crashed or could not be loaded makes the instance's
  **web:** health item `degraded`, with a tile and **Try again**. One that could not be loaded is
  tried again every 30 seconds by itself.

Not built yet:

- **Ad and tracker blocking (D7):** v2 ([draft design](../architecture/ad-blocking.md), which can
  also remove in-video ads), as for every web widget
  ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)).
- **Now playing** shows the page's Media Session title and artist (the channel), with the app's
  icon. Artwork is not shown: it is a remote image the renderer does not load.
- **Unexpected sign-out** is not noticed: telling would mean reading the partition's cookies.
- The other ADR-010 overrides (pop-ups, downloads, device permissions) are not settings yet. All
  stay denied.

### Searching by voice

What people can say, and which of several YouTube apps it is for, is in
[the Seneschal plugin](seneschal.md#searching-youtube). For it, the `youtube` declaration names three kinds of
page ([ADR-050](../adr/ADR-050-reading-web-app-results.md)):

| Page    | Address                        | Used for                                                     |
| ------- | ------------------------------ | ------------------------------------------------------------ |
| Results | `/results` with `search_query` | Opening the app on a search. The list is read only from here |
| A video | `/watch` with `v`              | Telling videos from other links, and playing one             |
| A Short | `/shorts/`                     | The same. It is played on a video's page                     |

A result is a heading with a link to a video or a Short. Adverts, channels, a playlist's own page, chapters and
quoted moments of a video are not.

This was tried with youtube.com on 30 December 2026, on a development machine and signed out:

- The first results are there 1 to 2.5 seconds after the page starts to load. Reading them takes about 50 ms.
- **Shorts** stand among the videos, sometimes first. On a video's page a Short plays once and has its title; on its
  own page another would follow.
- **A mix** is a link to its first video, which may be listed by itself too. Both count, and each is followed as
  YouTube has it, so that the mix goes on.
- **What was chosen** began within about a second, at the first try. While an advert plays, the page gives the
  advert's title for its own, so until the video plays, Now playing has the title from the list.
- **YouTube's question about cookies** lies over the page until it is answered, once for each instance. The results
  can be read behind it, but a video stops after a moment.

## Future work

- `widget.open` with the address of a video, and a search from Home Assistant, through the existing command and its
  exposure.
- Casting from a phone's YouTube app to the hub. A real receiver is not possible (Google Cast
  needs certified hardware; DIAL needs user-agent spoofing, ruled out by D3). The
  [DLNA plugin document](dlna.md#share-to-the-hub-d7) proposes **Share to the hub** instead, which
  needs the address above.
- Ad and tracker blocking in v2 (D7), on by default with a per-instance switch.
- A native T1 video browser over the YouTube Data API, only if the web site proves unsuitable on
  the panel.

## Definition of done

- [x] Decisions D1 to D7 settled; this document approved; D4's backup change approved and
      recorded in ADR-014.
- [x] ADR-022 accepted.
- [ ] ADR-022 media bridge and audio rule implemented in the shell and core.
- [ ] Spike S3 shows YouTube and YouTube Kids fullscreen staying within the widget.
- [ ] Spike S4 records whether three partitions (two adults, one kids') can sign in and stay
      signed in after a restart, and the exact main-frame origins the flows use; scopes updated.
- [x] Manifest with the `youtube` and `youtube-kids` declarations, validated by the core's
      manifest schema; setup offers one instance of each, and further instances of either can be
      added.
- [x] Each instance uses its own partition; signing in to one does not sign in another (the
      partitions are tested in the core; isolation of sign-ins shown in S4).
- [ ] Kids TV cannot reach youtube.com or any other site by link, redirect or pop-up; tested
      against the scope with recorded navigations.
- [ ] (Keyboard built, not checked on YouTube) Search works with the on-screen keyboard in two instances used at once.
- [x] A search by voice opens the results, and a video, a Short and a mix chosen from them play. Tried signed out,
      on a development machine.
- [ ] The same on the hub, signed in.
- [ ] A playing video holds the view; a paused one does not.
- [ ] An instance resumes its video and position within 24 hours, including after a restart;
      no snapshot contains cookies or account data.
- [ ] Now playing shows the video, and the doorbell pauses and resumes it.
- [ ] A second instance starting with sound pauses the first; a muted video (for example an
      Immich clip in the slideshow) keeps playing alongside.
- [ ] Partition cookies are encrypted where a desktop keyring exists, and backups leave web
      widget partitions out (D4).
- [ ] A crashed view shows an unavailable tile and recovers with **Retry**, without affecting
      other widgets.
- [ ] Checked on the real panel for touch, layout at the chosen zoom and video performance
      (spike S5); stated as unverified until then.
