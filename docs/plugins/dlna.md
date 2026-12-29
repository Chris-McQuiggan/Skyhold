# DLNA Cast Target Plugin

The canonical requirements are in [the design](../skyhold.md#46-media-session-and-casting);
this document adds provider-specific detail. Keep shared capability contracts provider-neutral;
put only this provider's behaviour here.

## Purpose

This plugin makes the hub a UPnP AV **MediaRenderer** on the home network
([ADR-008](../adr/ADR-008-dlna-cast-target.md)), the device type usually called a DLNA renderer.
Home Assistant, Music Assistant and phone apps can discover it and send it audio, video or a
picture to play, with play, pause, seek, stop and volume control. What plays joins the hub's one
media session, so:

- Now playing shows it;
- the doorbell pauses it;
- the one-audible-source rule applies to it
  ([ADR-022](../adr/ADR-022-one-audible-source-and-web-media-bridge.md));
- MQTT `media.*` commands reach it.

It is also how the hub plays music from Music Assistant
([Music Assistant plugin](music-assistant.md#purpose)).

The plugin answers the network protocol only. Playback runs in the renderer's own media
elements, and the Media widget and Now playing element show it; both are native T1 UI. The
plugin never decodes media.

This document also records what casting beyond DLNA would take
([Casting beyond DLNA](#casting-beyond-dlna)).

## Status

Built (v1). Spike S7 passed against a stand-in renderer (Home Assistant `dlna_dmr`, Music
Assistant), and Home Assistant, Music Assistant and an Android app cast to the reference hub
([v1 checklist](../qualification/v1.md#10-casting-dlna)); the other senders below are not all
checked. [ADR-008](../adr/ADR-008-dlna-cast-target.md)
records the choice of an in-house renderer.

| #   | Decision                                                                                                                                       | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | UPnP has no authentication. Who may cast?                                                                                                      | Any device on the hub's own IPv4 subnets or on **Additional sender subnets** listed in the configuration, and no one else. Where the hub is on a different network segment from the phones and laptops that should cast (for example a separate network for home devices), their segments are listed there ([Other subnets](#senders-on-other-subnets)). An optional allowlist of addresses narrows it further. An optional **Ask on the hub before playing from a new device** setting (off by default) shows an on-device prompt the first time an address casts. Guest Wi-Fi should be on an isolated network: a guest who can reach the hub can cast to it                                                                                                                                                                                                          |
| D2  | Where a cast appears                                                                                                                           | **Video**: wakes the display and opens the Media widget by the same rule as `widget.open` over MQTT: the adult zone, never replacing a widget that holds the view. If every widget in the adult zone holds the view, it opens in the shared zone instead. If the shared zone is busy too, the hub asks on the device to take over ([Placement](#placement-of-video-and-pictures)). A **Video casts** setting can instead ask where to play every time. **Audio**: plays without opening anything and shows in Now playing; when a `media.players` provider (Music Assistant, or any other plugin) is streaming its own queue to the hub, tapping Now playing opens the app whose source mapping is that provider instance; a cast from anywhere else opens nothing. **Pictures**: placed like video. A busy adult zone falls back to the shared zone and then to asking |
| D3  | What the sender's volume control changes                                                                                                       | The hub's **Media volume** (0–100, [ADR-036](../adr/ADR-036-sound-categories.md)), which the panel, Home Assistant and every hub source share. A sender may set it no higher than the hub's **Maximum cast volume** (default 80; set on the admin remote's Sound settings, design 4.5), so a phone or an automation cannot play at full output; the panel can go higher. The master volume (platform adapter) is not changed. Mute is the cast's own, and the factory-defaults preset only unmutes                                                                                                                                                                                                                                                                                                                                                                      |
| D4  | Media arrives from the sender's URL, but the renderer may load media only from the media path ([ADR-019](../adr/ADR-019-plugin-media-path.md)) | Proxy every cast through the media path, as the Immich plugin does for video. ADR-019 allows the audio content types (`audio/mpeg`, `audio/flac`, `audio/mp4`, `audio/aac`, `audio/ogg`, `audio/wav`) and **live streams**, meaning responses with no size and no ranges and no 32 MiB cap. Live streams are needed for radio and for Music Assistant's flow mode, and only `cast-target` instances may serve them. The renderer never receives a sender's URL                                                                                                                                                                                                                                                                                                                                                                                                          |
| D5  | Which UPnP service versions                                                                                                                    | MediaRenderer:1 with AVTransport:1, RenderingControl:1 and ConnectionManager:1, which every common sender supports, plus the optional `SetNextAVTransportURI` for senders that queue the next track. Owner addition: where it is cheap, also support the latest versions (MediaRenderer:3 and its services) for future integrations ([Service versions](#service-versions))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| D6  | Pictures (`object.item.imageItem`)                                                                                                             | Supported: JPEG, PNG and WebP are shown in the Media widget until stopped or replaced. They are cheap to support, and Home Assistant can push camera snapshots or charts this way                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| D7  | Casting beyond DLNA ([below](#casting-beyond-dlna))                                                                                            | No Google Cast, AirPlay or YouTube DIAL receiver: each needs a licence, certified hardware or user-agent spoofing. Instead, offer **Share to the hub**: a link shared from a phone through the Home Assistant app opens on the hub. For YouTube this needs `widget.open` to accept a URL inside a web widget's navigation scope, which is already the YouTube plugin's future work; it changes no exposure                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Manifest summary

| Field             | Value                                                                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kinds             | `cast-target`                                                                                                                                                                                                       |
| Provides          | None. A cast target feeds the core media session ([capability catalog](../architecture/capabilities.md#what-is-not-a-capability))                                                                                   |
| Consumes          | None                                                                                                                                                                                                                |
| Command requests  | None. The core turns sender actions into its media session; the plugin requests no core commands                                                                                                                    |
| Network           | Listens on UDP 1900 (SSDP multicast `239.255.255.250`) and one TCP port (default 49494). Sends GENA events to subscribers. Fetches media from the URLs senders give, under the [rules below](#security-and-privacy) |
| Storage           | Yes: the device UUID, so senders keep recognising the hub across restarts                                                                                                                                           |
| Runtime libraries | None. `node:dgram`, `node:http` and `fetch`, with a small in-house XML reader (design 4.6, section 11)                                                                                                              |

## Responsibilities

| Concern                                                                       | Owner                                                    |
| ----------------------------------------------------------------------------- | -------------------------------------------------------- |
| SSDP, device description, SOAP control, GENA eventing                         | This plugin                                              |
| Fetching the sender's media and serving it to the media path                  | This plugin                                              |
| Parsing DIDL-Lite metadata into title, artist, album, artwork and media class | This plugin                                              |
| Transport state the senders see (playing, paused, position, volume)           | This plugin, from the session status the core reports    |
| The hub's one media session, audible source and doorbell pause                | Core (design 4.6, ADR-022)                               |
| Playing the media                                                             | Renderer: the Media widget, or a background audio player |
| Opening the Media widget and waking the display for video                     | Core, by the D2 rules                                    |
| Who may cast (subnets, allowlist, ask first)                                  | This plugin, with the on-device prompt through the core  |

## User experience

**Casting music.** Someone picks "Skyhold (<room>)" in Home Assistant, Music Assistant or a phone app
and plays an album. The hub plays it with no widget opening, and Now playing shows the title,
artist and artwork with play and pause. Pausing on the hub pauses it in the sender's app too,
because the sender receives the new transport state.

**Casting video.** The display wakes and the Media widget opens in the adult zone, playing the
video with the standard frame controls; if the adult zone is busy it opens in the shared zone
([Placement](#placement-of-video-and-pictures)). While it plays it holds the view (design 4.7). **Stop**
in the widget ends the cast, and the sender sees it stopped. Closing the widget also stops it.

**Pictures.** A picture opens in the Media widget and stays until it is replaced or closed.

**Media widget, cast view.** This shows artwork or video, the title, artist and album, and
"Playing from <sender name>". It has play and pause, a seek bar when the duration is known, and
volume with a mute. Now playing has a next button while the sender has queued a next track, and no
previous one. The sender's name is the SSDP or HTTP `User-Agent`, or the device's friendly name when
the sender is itself a UPnP device; failing that, its address.

**One audible source.** A cast starting with sound pauses whatever had sound, and is paused by
the next source with sound (ADR-022). A paused cast says what paused it, and the sender sees it
paused.

**Doorbell.** The interrupt pauses the cast, and dismissing it resumes the cast. The sender sees
paused, then playing.

**Asking first (D1, optional).** A prompt in the shared zone asks "Play from <sender name>?" with
**Allow once**, **Always allow** and **Block**. Until it is answered, the sender gets a "transition
in progress" state; if it is not answered within 30 seconds, the cast is refused.

### Placement of video and pictures

Both questions below are shown as one card in the shared zone, not as placement targets and the
dock's second row. Their choices and time limits are as described.

The core places a video or picture cast; this changes nothing for `widget.open` over MQTT.

With **Video casts** set to open the Media widget (the default):

1. **Adult zone**, by the `widget.open` rule: a free target first, then the least recently used
   widget that does not hold the view.
2. **Shared zone**, by the same rule, when every widget in the adult zone holds the view.
3. **Ask to take over**, when both zones are busy. The display shows the placement targets
   (design 4.2), each labelled with the widget it would replace and "in use", and the dock's
   second row asks "<sender name> wants to play a video. Where should it play?" with **Sound
   only** and **Don't play**. Choosing a target replaces that widget, which is kept for resuming
   as usual: the person at the panel makes the choice, so no remote request replaces a held
   widget. If no one answers within 30 seconds, the cast is refused and the sender sees
   `STOPPED` with an error. A picture is offered the same targets without **Sound only**.

With **Video casts** set to ask where to play, every video or picture cast shows a choice in the
dock's second row: **Full screen**, **Adult zone**, **Shared zone** and, for video, **Sound only**.
Full screen opens the Media widget and expands it (`widget.fullscreen`), the nearest the layout
has to an overlay, because widgets never float over others
([ADR-015](../adr/ADR-015-band-layout-and-reach-zones.md)). A zone choice follows the rule above
within that zone, and offers its "in use" targets when the zone is busy. With no answer within
10 seconds, as for placement targets, the default rule applies.

When **Ask on the hub before playing from a new device** (D1) also applies, that prompt comes
first.

## Commands

No new commands, and no change to the exposure table.

- `media.play`, `media.pause`, `media.seek` and `media.stop` without a `player` argument act on
  the hub's own media session (ADR-021). While a cast is playing, they act on the cast, from the
  UI and from MQTT.
- The cast's volume is the hub's Media volume, set with `audio.volume`
  ([ADR-036](../adr/ADR-036-sound-categories.md)): the sender and the panel see each other's
  changes. `GetVolume` reports it from the last status the core sent.
- With a `player` argument they act on a `media.players` speaker. Music Assistant lists the hub's
  renderer as a player, so the hub can be reached either way; the
  [Music Assistant plugin](music-assistant.md#mediaplayers-d1-adr-021) marks it "This hub".
- `media.next` plays the item that the sender queued (`SetNextAVTransportURI`) early. A sender that keeps
  its queue to itself, as many phone apps do, can be skipped only where it plays from, and nobody can go back
  to an item it has played. When the cast is the queue of a `media.players` provider, as from Music
  Assistant, both act on that queue instead
  ([core contracts](../../packages/core/README.md#skipping-and-muting)).
- `media.mute` and the sender's mute are one and the same, so each shows the other's.
- The buttons for a cast on the panel use the UI-only `cast.media`, which never reaches another
  source.

## Configuration

Per instance; normally there is one. No credentials.

Required: none. The defaults work on a home network.

Optional:

- **Name** shown to senders. The default includes the hub's `instanceId`, for example
  "Skyhold (kitchen)", so two hubs on one network can be told apart; a second `cast-target`
  instance on the same hub also adds its own instance ID. A configured name must be unique on
  the network, and Settings warns when another renderer announces the same name. Each instance
  has its own stored UUID either way.
- **Network interfaces** to announce on (default: every interface with a private IPv4 address).
- **HTTP port** (default 49494).
- **Who may cast** (D1): the hub's own subnets (default), plus **Additional sender subnets** in
  CIDR form (for example `192.168.10.0/24`); or only listed
  addresses. Ask on the hub before playing from a new device: off by default.
- The **Maximum cast volume** (D3) is not an instance setting: it is the hub's, on the admin
  remote's Sound settings with the boost and limiter that follow it (design 4.5).
- **Video casts** (D2): open the Media widget (default), ask where to play, or play sound only.
  Pictures follow the same setting, except that sound only does not apply to them.
- **Announce interval**: the SSDP `max-age`, default 1800 seconds. NOTIFY messages are sent at a
  third of it.

## Integration

### Protocols and official documentation

UPnP AV is published by the Open Connectivity Foundation
([UPnP resources](https://openconnectivity.org/developer/specifications/upnp-resources/upnp/mediaserver2-and-mediarenderer2/),
[AV Architecture:1](https://upnp.org/specs/av/UPnP-av-AVArchitecture-v1.pdf)). The DLNA
guidelines are not public, and the DLNA organisation dissolved in 2017. The plugin follows the
UPnP specifications, and DLNA conventions only where senders rely on them (`protocolInfo` fourth
fields, `DLNA.ORG_*` flags), which are checked in S7.

| Layer       | What the plugin does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSDP        | Joins `239.255.255.250:1900` on each chosen interface. Sends `ssdp:alive` NOTIFY messages for the root device, the device UUID, the device type and each service type at start and every `max-age / 3`, and `ssdp:byebye` on a clean stop. Answers M-SEARCH for `ssdp:all`, `upnp:rootdevice`, its UUID, `urn:schemas-upnp-org:device:MediaRenderer:1` and its service types, after a random delay within the request's `MX`. `LOCATION` uses the address of the interface the request arrived on. IPv4 only in v1                                                                                                                                                                                                                                                                                                                                                                                               |
| Description | `GET /description.xml` returns the device description (friendly name, manufacturer "Skyhold", model, UUID, an icon, the three services). `GET /<service>.xml` returns each SCPD                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Control     | SOAP 1.1 `POST /<service>/control`. AVTransport: `SetAVTransportURI`, `SetNextAVTransportURI`, `Play`, `Pause`, `Stop`, `Seek` (`REL_TIME`, `ABS_TIME`; offered and accepted only when the source gives its size and answers byte ranges, so never for a live stream, which the hub relays unbounded), `Next`, `Previous`, `GetTransportInfo`, `GetPositionInfo`, `GetMediaInfo`, `GetTransportSettings`, `GetDeviceCapabilities`, `GetCurrentTransportActions`. RenderingControl: `GetVolume`, `SetVolume`, `GetMute`, `SetMute`, `ListPresets`, `SelectPreset` (`FactoryDefaults` only). The volume reported is the hub's Media volume, also while nothing is cast: the core tells an idle renderer the level when it starts and whenever it changes. ConnectionManager: `GetProtocolInfo`, `GetCurrentConnectionIDs` (`0`), `GetCurrentConnectionInfo`. Anything else returns UPnP error 401 (invalid action) |
| Eventing    | GENA `SUBSCRIBE`, renewal and `UNSUBSCRIBE` on `/<service>/event`. AVTransport and RenderingControl send `LastChange` (the event XML for instance `0`), moderated to at most one event per 200 ms; ConnectionManager sends `SourceProtocolInfo`, `SinkProtocolInfo` and `CurrentConnectionIDs`. Subscriptions time out as granted (default 1800 s; at most 64 subscribers)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Metadata    | DIDL-Lite from `CurrentURIMetaData`: `dc:title`, `upnp:artist` or `dc:creator`, `upnp:album`, `upnp:albumArtURI`, `upnp:class`, and `res` with `protocolInfo` and `duration`. Missing metadata is not an error: the class is then taken from the content type of the response                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

The sink `protocolInfo` lists only formats the renderer can play. Electron's Chromium plays these
types; HEVC is not listed because it depends on the GPU. The final list is confirmed in S7:

```text
http-get:*:audio/mpeg:*      http-get:*:audio/flac:*    http-get:*:audio/x-flac:*
http-get:*:audio/mp4:*       http-get:*:audio/aac:*     http-get:*:audio/ogg:*
http-get:*:audio/wav:*       http-get:*:audio/x-wav:*   http-get:*:video/mp4:*
http-get:*:video/webm:*      http-get:*:image/jpeg:*    http-get:*:image/png:*
http-get:*:image/webp:*
```

Raw PCM (`audio/L16`), MPEG-2 and Matroska are not listed. A sender that offers only those gets
UPnP error 714 (illegal MIME type).

### Service versions

v1 announces version 1 only. Version 3 (steps 2 and 3) is vx.

D5 asks for the latest versions where it is cheap. The current UPnP AV versions are
MediaRenderer:3 with AVTransport:3, RenderingControl:3 and ConnectionManager:3. A later version
keeps everything in version 1, and a device must answer an M-SEARCH for an earlier version with
that version in `ST`, so version 1 senders still find it.

1. Version 1 is built and tested first, and S7 runs against it.
2. During implementation, the version 3 service descriptions are compared with version 1. The
   additions that are required (for example `GetMediaInfo_Ext`, added in AVTransport:2) are
   implemented when they can be answered from state the plugin already has. Optional additions,
   such as synchronised playback and playlists, are not.
3. The plugin then announces version 3, provided Home Assistant, Music Assistant and the Android
   sender still discover and control it. Some senders match the device type text exactly, so a
   sender that fails keeps the hub on version 1, and the reason is recorded here.

### XML

SOAP bodies, DIDL-Lite (which arrives escaped inside a SOAP argument) and the outgoing documents
are handled by a small in-house reader and writer for this fixed vocabulary:

- documents with a `DOCTYPE` are refused, so no entity expansion or external entities;
- requests are limited to 64 KiB and DIDL-Lite to 32 KiB;
- the five predefined entities and numeric character references are decoded, and everything
  written is escaped.

Tests use recorded requests from Home Assistant, Music Assistant and BubbleUPnP.

### SDK contract

`cast-target` is a plugin kind without an SDK contract yet. Proposed, to be defined in
`packages/sdk` with the implementation:

- **Plugin to core:**
  - `cast.load` with a media ref, the media class (`audio`, `video`, `image`), metadata (title,
    artists, album, an artwork ref, duration), and the sender's address and name;
  - `cast.transport`, one of `play`, `pause`, `stop`, or `seek` with seconds;
  - `cast.volume`, with a level and mute;
  - `cast.queued`: whether the sender has queued an item to follow this one, which the plugin keeps.
- **Core to plugin:** `cast.status`, with the state (`playing`, `paused`, `stopped`,
  `transitioning`), position, duration, volume and mute, the reason for a pause (for example
  `doorbell` or `other-source`), whether it stopped because it played to its end (`ended`), and errors.
  The plugin answers queries such as `GetPositionInfo` and builds GENA events from it. `cast.skip` asks it
  to go on to the item the sender queued.
- **Ask first (D1):** the plugin holds the cast as `transitioning` and asks the core with
  `cast.authorise`. The core shows the on-device prompt and answers.

The core owns the session. The renderer's player reports progress back to the core through the
bridge, and the plugin never talks to the renderer.

### Data flow

1. The sender calls `SetAVTransportURI` with a URL and metadata, then `Play`.
2. The plugin checks the sender (D1) and the URL ([rules below](#security-and-privacy)). It makes
   a `HEAD` request (falling back to a ranged `GET`) for the content type and size, and sends
   `cast.load` with a fresh media ref.
3. The core makes the cast the hub's media session and applies ADR-022 and D2. The renderer loads
   `/_media/<instance>/<ref>`.
4. The media path asks the plugin for the bytes. The plugin fetches from the sender's URL,
   passing `Range` through, and relays the response. A live stream is relayed as an
   [unbounded response](../adr/ADR-019-plugin-media-path.md)
   (D4), and so is a file whose sender refuses ranges, which then cannot be seeked.
5. Sender commands become `cast.transport` and `cast.volume` calls. Changes on the hub come back
   as `cast.status`, and the plugin turns them into GENA events.

Artwork from `upnp:albumArtURI` is served through the media path in the same way.

## Security and privacy

- **Senders (D1).** Requests from addresses outside the allowed set get `403` on HTTP and no
  answer on SSDP. Without authentication, any device that is allowed can play anything,
  including to children, so the setting text says so.
- **URLs the plugin fetches.** Only `http` and `https`. These addresses are refused:
  - loopback;
  - link-local (`169.254.0.0/16`). This includes `169.254.169.254`, the address cloud
    platforms use for their instance metadata service, which is a common target
    for making a server fetch a URL on an attacker's behalf;
  - the hub's own addresses;
  - unspecified and multicast addresses.

  Redirects are followed at most three times and checked again each time. LAN addresses and
  internet radio stay allowed, because senders need them. The response must have a content type
  in the sink list; anything else stops the cast with an error to the sender. Fetched bytes go
  only to the renderer and never back to a sender, so a request to an internal service cannot
  return its contents.

- **No credentials** are held. A sender's URL can carry a token (Music Assistant and Home
  Assistant media URLs sometimes do), so URLs are never logged or shown in the UI. The log
  records the host and a hash.
- **MQTT.** The cast's title and state reach `state/media` like any hub media, with no URLs and
  no sender addresses.
- **Ports.** UDP 1900 and the HTTP port must be open on the LAN interface. The host firewall
  ([nftables](../../apps/shell/deploy/host/nftables.conf)) gets explicit rules for them when its
  application ports are settled.

## Senders

| Sender          | Expected behaviour                                                                                                                                                                                                                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home Assistant  | The [DLNA Digital Media Renderer integration](https://www.home-assistant.io/integrations/dlna_dmr/) discovers the renderer by SSDP and subscribes to events through a listener on a port it chooses (configurable as the **Event listener port**). `media_player.play_media` works for media sources and plain HTTP URLs. If multicast fails, **Poll for device availability** keeps it connected |
| Music Assistant | The [DLNA provider](https://www.music-assistant.io/player-support/dlna/) discovers it, sometimes after several minutes. Defaults to **flow mode**, one continuous stream, which needs the live streams in D4. FLAC is the default output codec. The hub becomes a "universal player" in Music Assistant                                                                                           |
| Phones          | Android apps that cast to DLNA renderers (for example BubbleUPnP, or the "Play to" option in media apps) work as ordinary senders. iOS has few such apps. The YouTube, Netflix and Spotify apps do not cast to DLNA at all; Spotify reaches the hub through Music Assistant instead ([below](#casting-beyond-dlna))                                                                               |

### Senders on other subnets

When the hub and the devices that cast are on different subnets, for example where home devices
have a network of their own, the senders' subnets are listed in **Additional sender subnets**
(D1). Being allowed is not enough on its own:

- **Discovery.** SSDP is multicast, and routers do not forward it between subnets by default.
  Either the router relays SSDP between the two networks ([Relays](#discovery-relays)), or the
  sender
  is pointed at the description URL that Settings shows. Home Assistant's DLNA integration
  takes that URL in its manual setup; many phone apps do not, so for phones the relay is
  the practical route. The plugin answers an M-SEARCH from an allowed subnet by unicast, giving
  the address of the interface that routes to the sender in `LOCATION`.
- **Firewall between the subnets.** Senders must reach the hub's HTTP port. The hub must reach
  each sender's event listener for GENA, and the server holding the media, which on a phone is
  often the phone itself.
- **Host firewall.** The hub's nftables rules for UDP 1900 and the HTTP port accept the
  configured subnets as well as the local ones.

### Discovery relays

Discovery is the only multicast traffic that has to cross subnets; everything after it is
ordinary unicast that the firewall rules above allow. Two protocols are involved, and they need
two different relays: an mDNS repeater (often called an mDNS reflector, or Bonjour gateway) does
not carry SSDP, and an SSDP relay does not carry mDNS.

| Protocol | Group and port              | Service                 | Needed for                                                                                          | Between                                                               |
| -------- | --------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| SSDP     | `239.255.255.250`, UDP 1900 | The hub's MediaRenderer | Senders finding the hub as a DLNA renderer                                                          | Each sender subnet and the hub's subnet, in both directions           |
| mDNS     | `224.0.0.251`, UDP 5353     | `_spotify-connect._tcp` | The Spotify app finding the hub through Music Assistant ([below](#spotify-through-music-assistant)) | Each subnet with Spotify apps and the Music Assistant server's subnet |

Notes:

- The Spotify Connect device is announced by the Music Assistant server, not by the hub, so the
  mDNS relay joins the Spotify apps' subnets to Music Assistant's subnet, which may not be the
  hub's. Its
  TXT record carries a `CPath` to Spotify's ZeroConf API on a port Music Assistant chooses for
  each player, so those devices must also reach the Music Assistant server on that port.
- Where the router lets the mDNS relay be limited to named services, only
  `_spotify-connect._tcp` is needed. Reflecting every service makes every device that announces
  itself on one network visible on the other.
- Home Assistant and Music Assistant normally share the hub's subnet or have a route to it, so
  their own discovery of the hub needs no relay. If they are on another subnet, the SSDP relay
  covers them too.
- **Share to the hub** (D7) needs no relay: the Home Assistant app reaches Home Assistant by its
  URL, and the automation reaches the hub over MQTT.
- Not needed for v1, listed for later: `_raop._tcp` and `_airplay._tcp` for AirPlay audio
  ([Future work](#future-work)), and `_matterd._udp` for Matter Casting
  ([below](#casting-beyond-dlna)).

To check from a machine on a sender subnet: `avahi-browse -rt _spotify-connect._tcp` lists the
Connect devices, and a UPnP browser (for example BubbleUPnP's renderer list) shows the hub's
renderer.

## Casting beyond DLNA

The design's open question asks what it would take for phones to cast anything to the hub,
including from the YouTube app. Findings, checked in November 2026:

| Route                        | What it needs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Verdict                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Cast                  | Senders (Chrome, Android, the YouTube app) check the receiver's device certificate, which chains to Google's root through a key fused into certified hardware ([Chromecast device authentication](https://tristanpenman.com/blog/posts/2025/03/22/chromecast-device-authentication/)). Open-source receivers either skip this, and so work only with special senders, or reuse signatures taken from rooted devices                                                                                                                                                                                                                                                                                                                                                                           | Not possible on the hub without a Google licence and certified hardware                                                                                 |
| YouTube "Watch on TV" (DIAL) | The YouTube app pairs with the TV interface at `youtube.com/tv` through DIAL and the undocumented Lounge API. YouTube serves that interface only to TV user agents, so it would need user-agent spoofing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Ruled out by [YouTube D3](youtube.md) (no user-agent changes) and by the undocumented API                                                               |
| AirPlay                      | Apple licenses receivers through MFi. Reverse-engineered receivers exist (audio: shairport-sync; screen mirroring: UxPlay); they are system daemons outside the allowlist and would need their own route into the media session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Not v1. Audio-only AirPlay through shairport-sync as a system package is possible later ([Future work](#future-work))                                   |
| Matter Casting               | A phone app (the casting client) finds a **Casting Video Player** by DNS-SD, is commissioned to it once through User Directed Commissioning and a passcode, and then sends Content Launcher and Media Playback commands to the same provider's **content app** on the player. Each content app names the clients it accepts ([Amazon: Matter Casting](https://developer.amazon.com/docs/fire-tv/overview-of-matter-casting.html), [Matter SDK casting APIs](https://project-chip.github.io/connectedhomeip-doc/examples/tv-casting-app/APIs.html)). Players today are Fire TV and Echo Show, and Prime Video is the main client; YouTube, Netflix and Spotify have not adopted it. A receiver on the hub needs the Matter SDK (C++) and, for each provider, a content app the hub cannot have | Not pursued: no widely used sender app can cast to it. Revisit if YouTube or Jellyfin become Matter Casting clients ([Matter Casting](#matter-casting)) |
| Miracast (screen mirroring)  | Wi-Fi Direct on the hub, plus a sink implementation. Linux support is experimental                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Not pursued                                                                                                                                             |
| Spotify Connect              | Spotify's Embedded SDK is licensed to hardware partners only, and new partners are currently accepted only for devices with a voice assistant; each device is certified by Spotify ([Commercial Hardware](https://developer.spotify.com/documentation/commercial-hardware/)). Music Assistant's [Spotify Connect plugin](https://www.music-assistant.io/plugins/spotify-connect/) advertises any Music Assistant player as a Connect device, and the hub's renderer is one                                                                                                                                                                                                                                                                                                                    | **Cheap, recommended.** No hub code: enabled in Music Assistant for the hub's player, it plays over DLNA ([below](#spotify-through-music-assistant))    |
| **Share to the hub** (D7)    | The Home Assistant apps can share a link from any app's share sheet. Each share fires a `mobile_app.share` event with `url`, `text`, `caller` (on Android) and the user ([Sharing](https://companion.home-assistant.io/docs/integrations/sharing/)). An automation turns a YouTube link into `widget.open` over MQTT                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | **Cheap, recommended.** Works from the YouTube app and any app that shares links, with no new protocol and no new exposure                              |

### Share to the hub (D7)

1. The YouTube plugin's `widget.open` gains a `url` argument. It is accepted only when the URL is
   inside the instance's navigation scope ([ADR-010](../adr/ADR-010-web-widget-content-policy.md)),
   and it opens that page, keeping the `t` position. Anything else is refused. This is already
   listed in [the YouTube plugin's future work](youtube.md#future-work); it would move into its v1
   scope. `widget.open` is already exposed to MQTT, so the exposure table does not change.
2. Skyhold documents a Home Assistant automation, published as a blueprint. It runs on
   `mobile_app.share`, matches `youtube.com`, `youtu.be` and `youtubekids.com` URLs, and
   publishes to `skyhold/<id>/cmd/widget.open`. It chooses the YouTube instance from the
   sharing user (for example each adult's own instance), with Kids TV for YouTube Kids links.
3. The same automation can later handle other links: Jellyfin item links, once the Jellyfin
   plugin exists, or direct media URLs played through this cast target.

The Home Assistant plugin could listen for `mobile_app.share` itself instead of using an
automation. But a plugin requesting `widget.open` needs `plugin` exposure for that command, which
changes the approved exposure table, so it is not proposed.

### Spotify through Music Assistant

The Spotify app sees the hub as a Spotify Connect speaker, but the
hub runs no Spotify code:

1. In Music Assistant, the Spotify Connect plugin is set up, and the hub's player is selected under
   **Connected players**.
2. Someone picks the hub's name in the Spotify app. Music Assistant receives the audio and streams
   it to the hub over DLNA, in flow mode, so it needs the live streams in D4.
3. On the hub it is a cast from Music Assistant: Now playing, the one-audible-source rule, the
   doorbell pause and **Maximum cast volume** apply as for any cast.

Music Assistant offers two engines. **Spotify Soloist** is Spotify's own engine, downloaded from
Spotify during setup; a Premium account is needed to create its key, and then Free or Premium
accounts can play. **go-librespot** is reverse-engineered, intended for Premium accounts created
before December 2024, and may stop working when Spotify changes its service. Music Assistant
recommends Soloist. Known limits: a short delay between the app and the sound, and volume sync
from the Spotify app is unreliable in current Music Assistant releases. The phone must be on the
same network as the Music Assistant server for the app to find the device, or the router must
relay `_spotify-connect._tcp` ([Discovery relays](#discovery-relays)).

A Connect receiver on the hub itself is not pursued: Spotify's SDK is not available to the
project, and a reverse-engineered receiver such as librespot would be a system daemon outside the
allowlist, as AirPlay would be.

### Matter Casting

Matter Casting is an open standard, which makes it look like the way around Google Cast's
certificates. It is not, because it casts to apps rather than to a screen. Casting from Prime
Video's phone app launches content in Prime Video's app on a Fire TV; the client's attestation
says which content apps it may reach, and the player checks for a matching one before
commissioning. The hub's content is web widgets and native widgets, not provider apps, so a
provider's phone app would find nothing on the hub to cast to.

What the hub could do is implement the Casting Video Player device type with its own content
apps, for example Media widget playback of a URL. Only a client built for Skyhold would use
it, which DLNA and Share to the hub already cover, and it would add the Matter SDK, a large C++
dependency outside the allowlist. A casting audio player is still being specified. If a widely used sender app (for example YouTube, Jellyfin or Plex)
gains Matter Casting and accepts other players' content
apps, this is the route to revisit.

## Failure behaviour

| State      | Examples                                                                                                                         | Behaviour                                                                                                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | UDP 1900 cannot be joined on an interface; no private IPv4 interface yet (network still starting); a GENA subscriber unreachable | Keeps serving on what works and retries each minute. Settings shows "Not discoverable" with the description URL, so a sender can be pointed at it directly. Unreachable subscribers are dropped after their timeout                                           |
| `degraded` | The sender's media fails (refused, unsupported type, stream ends early, no first byte in 15 s)                                   | The cast stops with a message in the Media widget or as a toast for audio ("Couldn't play from <sender>"). The sender sees `STOPPED` with an error. Other playback is unaffected                                                                              |
| `down`     | The HTTP port is in use; the plugin process crashes                                                                              | Health shows the reason. Supervised restarts use backoff and the circuit breaker (design 9). A cast in progress stops, and the media session clears. Nothing else is affected, and the sender sees the renderer disappear until the restart's NOTIFY messages |

## Implementation notes

Built in [`plugins/dlna`](../../plugins/dlna/), with the core's cast session
([`services/cast.ts`](../../packages/core/src/services/cast.ts)), the `cast-target` SDK contract
([`sdk/cast.ts`](../../packages/sdk/src/cast.ts)) and ADR-019 in the media path:

- SSDP, the device and service descriptions (MediaRenderer:1), SOAP control for every action in
  the table, GENA with `LastChange`, the in-house XML reader, DIDL-Lite metadata, the D1 sender
  rules and the fetch rules (checked on the address each connection actually uses, so a name
  cannot resolve to a forbidden address afterwards, and again after each redirect).
- Media and artwork are proxied as media refs. A source without ranges or a size is relayed as an
  unbounded stream. `audio/x-flac` and `audio/x-wav` are served as `audio/flac` and `audio/wav`.
- `SetNextAVTransportURI` is kept by the plugin, which loads the next item when the current one has
  played to its end, on `Next`, and when someone skips on the hub. After a stop it loads nothing.
- **Mute:** it stays for what the same sender plays within 30 seconds of its own stop, because some senders
  stop between two tracks. Stopping on the hub ends it.
- The core places video and pictures by the D2 rule (adult zone, then shared zone, never
  replacing a widget that holds the view), wakes the display, and opens the non-launchable
  Media widget (`cast`). Audio plays in a background player and shows in Now playing. The
  doorbell pauses and resumes the cast, and closing the Media widget stops it.
- The default name is "Skyhold (<host name>)": a plugin does not know the hub's `instanceId`.

- **Asking first (D1):** `askNewSenders`. A new sender's item is held outside the hub's session:
  until someone allows it, it plays nothing, controls nothing and changes nobody else's view.
  "Always" and "Block" are kept by address in `senders.json` in the instance's data directory;
  turning asking off forgets both, which is how a device is unblocked. "Allow once" lasts until
  the sender stops, another device casts, or 10 minutes pass without it casting. An unanswered
  question is not asked again for a minute, and a blocked sender's URL is never fetched. The
  prompt shows the address beside the name, because senders choose their own name.
- **Video casts (D2):** `videoCasts` (`open`, `ask` or `sound`), the take-over question and **Sound
  only**, which lasts for what the same sender plays next until it is stopped. Both questions are
  one card in the shared zone, with a button for each place named by what it would replace, instead
  of placement targets and the dock's second row, accepting that a child can reach the buttons
  that replace an adult's app. Only `cast.answer` (UI-only) answers them.
- **Volume (D3):** the core enforces the hub's cap, for the sender and the hub.
- **Media widget:** a seek bar when the player knows the length (a live stream has none), volume
  up to the cap, and a toast when a background cast fails.
- **Firewall:** LAN-only rules for UDP 1900 and port 49494 in the host's nftables file. A changed
  port, or a sender subnet outside the private ranges, needs the rules changed to match.
- The one-audible-source rule (ADR-022) applies in the core.

Version 3 announcements moved to vx; v1 announces version 1.
Not verified: every sender in the table, and the firewall rules on a host. Development under WSL
cannot test discovery, because WSL's network does not carry multicast from the LAN.

## Future work

- Version 3 announcements (vx, [Service versions](#service-versions)).
- IPv6 announcements.
- AirPlay audio through shairport-sync as a system package feeding the media session, for iPhone and Mac
  casting beyond Share to the hub.
- Matter Casting, if widely used sender apps adopt it ([Matter Casting](#matter-casting)).
- Sendspin as Music Assistant's route to the hub ([Music Assistant D6](music-assistant.md)).
- A MediaServer (content directory) so other renderers can browse the hub. Not planned.

## Definition of done

- [x] Spike S7 recorded: Home Assistant and Music Assistant discover the renderer and control
      it, and pause and resume work.
- [ ] Discovered by Home Assistant (`dlna_dmr`), Music Assistant and one Android sender, and
      still recognised after a restart (stable UUID).
- [ ] Audio (MP3, FLAC, AAC), Music Assistant flow mode, internet radio, H.264 MP4 video and a
      JPEG picture play, with play, pause, seek, stop and volume from the sender and from the
      hub, and the sender's state stays in step through GENA events.
- [ ] The cast takes part in the one-audible-source rule, the doorbell pauses and resumes it,
      MQTT `media.pause` reaches it, and a video cast holds the view.
- [ ] Senders outside the allowed set are refused. Forbidden URLs, including loopback,
      link-local and the hub's own addresses after redirects, are never fetched. URLs never
      appear in logs.
- [ ] XML input with a `DOCTYPE`, or over the size limits, is refused. Tests use recorded
      requests from each sender.
- [ ] Non-blocking: Spotify plays on the hub through Music Assistant's Spotify Connect plugin.
- [x] A forced plugin failure stops only the cast and recovers through the supervisor.
- [x] ADR-019 covers audio and live streams (D4).
- [ ] Hardware: playback on the laptop and on the panel's speakers. The Pi 5 check is
      non-blocking ([design section 13](../skyhold.md#13-hardware-qualification)).
