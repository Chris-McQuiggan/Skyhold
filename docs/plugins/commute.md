# Commute Plugin

The canonical requirements are in [the design](../skyhold.md#81-ambient-view); this document
adds provider-specific detail. Keep shared capability contracts provider-neutral; put only this
provider's behaviour here.

This document is an **investigation**. It records what is known, what the options are and what
is recommended for every part of the work, so the maintainer can choose before anything is built. It
may conclude that "commute" is not one plugin but a core feature fed by provider plugins (see
[D1](#d1-where-the-commute-logic-lives)); if so, the parts move to the design, an ADR and the
provider plugins' documents once approved.

## Purpose

The ambient view's Commute element (design 8.1) shows travel time to fixed destinations from the
`travel.time` capability, which the Home Assistant plugin fills from travel-time sensors. That is
enough for one person driving to one office every day. It does not cover:

- **who** is travelling: each commuter has their own destination and time;
- **where** they go today: the place of work can change from day to day (office, another site, a
  client, home);
- **when** they must arrive, and therefore when to leave;
- **how** they travel: by car (traffic) or by public transport (metro, rail, tram or bus, with
  the status of the lines used);
- days without a commute (working from home, holidays, weekends).

The goal: at a glance from across the kitchen, each person who commutes today sees when to leave,
how long it will take, and whether anything on their way is disrupted, in words.

```text
+--------------------------------------------+
|  Commute                                   |
|  (A) Alex  → Canary Wharf   Leave by 07:52 |
|      Tube 41 min · Minor delays: Jubilee   |
|  (S) Sam   → Reading office Leave by 08:05 |
|      Car 52 min · 9 min slower than usual  |
|  (J) Jo    Working from home today         |
+--------------------------------------------+
```

## Status

Draft, awaiting approval; v2. The Commute element's pages are decided in
[ADR-034](../adr/ADR-034-commute-pages-and-departures.md) and do not depend on this document; D8
here changes only what the travel times page shows. Nothing here is decided: every section ends in
recommendations, collected in the [decisions table](#decisions); [Investigation
tasks](#investigation-tasks) lists what must be checked first.

## What exists today

| Piece                    | State                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `travel.time` capability | Implemented: `destinations[]` with `name`, `minutes`, optional `usualMinutes`, `updatedAt` ([`capability-data.ts`](../../packages/sdk/src/capability-data.ts)) |
| Home Assistant plugin    | Fills `travel.time` from configured sensors (a name, a minutes sensor and an optional usual-time sensor). Read-only: it calls no Home Assistant actions        |
| Commute element          | [`CommuteWidget.vue`](../../apps/ui/src/widgets/CommuteWidget.vue) lists destinations and says "n min slower" in words                                         |
| `calendar.events`        | Implemented, with `location` and `description` on events; the Home Assistant plugin fetches configured calendars                                               |
| `presence`               | Room occupancy only (`occupied`, `since`). There is no notion of which person is home                                                                          |
| People                   | None by design: "No user profiles … a plugin instance is bound to a login (account), never to a person" (design 1, 5.2)                                        |

## Data sources

Researched in November 2026 against current official documentation. Recheck before
implementing.

### Home Assistant: driving and transit times

| Integration                                                                               | What it offers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Notes                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Waze Travel Time](https://www.home-assistant.io/integrations/waze_travel_time/)          | Sensors per configured route, polled every 5 minutes. Origin and destination may be an address, coordinates, or an entity (`zone`, `person`, `device_tracker`, or a sensor whose state is coordinates). Action [`waze_travel_time.get_travel_times`](https://www.home-assistant.io/actions/waze_travel_time.get_travel_times/) returns `routes[]` (`name`, `distance`, `duration` in minutes, `street_names`) for any origin and destination, with `realtime`, `vehicle_type` and avoid options. No arrive-by time | Free, no key; Waze's unofficial service. **Since about September 2026 addresses fail** (403 or "malformed request"); coordinates and zones still work ([issue #191329](https://github.com/home-assistant/core/issues/191329), [#183673](https://github.com/home-assistant/core/issues/183673)). Car, taxi or motorcycle only |
| [Google Maps Travel Time](https://www.home-assistant.io/integrations/google_travel_time/) | Sensors (every 10 minutes, or on demand with `homeassistant.update_entity`), entity origins and destinations. Actions `google_travel_time.get_travel_times` and [`google_travel_time.get_transit_times`](https://www.home-assistant.io/actions/google_travel_time.get_transit_times/), the latter with `transit_mode`, `transit_routing_preference`, and `departure_time` **or** `arrival_time`. Routes carry `duration` (seconds) and `static_duration_text` (without traffic)                                    | Needs a Google Cloud key with billing enabled (Routes API; 5,000 free requests a month). Handles addresses. The transit response gives durations, not the lines used                                                                                                                                                         |
| [London Underground](https://www.home-assistant.io/integrations/london_underground/)      | One sensor per chosen line; state is TfL's status ("Good Service", "Minor Delays", "Part Suspended", …) with a `Description` attribute. Tube, Overground and DLR                                                                                                                                                                                                                                                                                                                                                   | From TfL open data. Status only: no journey times. The documentation does not mention the Elizabeth line; check                                                                                                                                                                                                              |
| Calendars (Google, CalDAV, Microsoft 365, remote ICS, …)                                  | `calendar.*` entities; events with `location`. Already read by the Home Assistant plugin for `calendar.events`                                                                                                                                                                                                                                                                                                                                                                                                     | A source for "where is work today" (see [D3](#d3-where-and-when-the-schedule))                                                                                                                                                                                                                                               |
| `person`, `zone`, Companion app                                                           | Whether each person is home, in a named zone (for example `zone.office`) or away                                                                                                                                                                                                                                                                                                                                                                                                                                   | A source for "has this person already left"                                                                                                                                                                                                                                                                                  |

### Public transport providers

Public transport data is regional, so each region is a provider plugin behind the same
provider-neutral capabilities ([D6](#d6-new-capabilities-and-home-assistant-plugin-changes)). TfL
is investigated first because the first deployment is in London; nothing in the commute service
depends on it.

#### Transport for London Unified API

[TfL's API](https://api.tfl.gov.uk/) is free with a registered `app_key` (a 500 requests per
minute plan). Relevant endpoints:

- `GET /Line/Mode/{modes}/Status` and `GET /Line/{ids}/Status`: status of tube, Elizabeth line,
  Overground, DLR, tram and bus lines, with reasons and disruption periods.
- `GET /Journey/JourneyResults/{from}/to/{to}` with `date` (`yyyyMMdd`), `time` (`HHmm`),
  `timeIs` (`Arriving` or `Departing`), `mode` and `journeyPreference`: journeys with legs, the
  lines each leg uses, durations and disruptions. An arrive-by journey gives the leave time
  directly.
- `GET /StopPoint/Search`: station lookup for settings.

Terms: the [Transport Data Service licence](https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service)
(Open Government Licence v2.0 with TfL amendments) allows this use. It requires the attribution
"Powered by TfL Open Data" and an Ordnance Survey and Geomni credit, no TfL logos or suggestion of
an official app, and limits traffic per feed. The attribution must appear on the hub, for example
in the Commute widget's details.

#### Other regions

- **GTFS and GTFS-Realtime:** the open formats in which many operators worldwide publish
  timetables, live trip updates and service alerts. A generic GTFS provider could give line status
  from service alerts in any region that publishes them. Journeys with an arrive-by time also need
  a routing engine (for example OpenTripPlanner) run against those feeds, which is a separate
  service. To investigate before a second region is supported.
- **Google transit through Home Assistant:** works wherever Google has transit data, but gives
  durations only, not the lines used, so no line status ([above](#home-assistant-driving-and-transit-times)).
- **National and regional APIs:** for example National Rail (Darwin, Rail Data Marketplace) for
  rail in Great Britain outside TfL. Each would be its own provider plugin. The
  approved [UK Transit plugin](uk-transit.md) is one plugin for National Rail and TfL instead,
  for line status and live departures; journeys stay in this investigation.

### Other providers considered

- **HERE, TomTom routing:** official APIs with free tiers and arrive-by support. Each would be a
  new account, key and plugin; Waze and Google through Home Assistant cover driving already.
- **Citymapper:** no public API for this use.

## Design options

### D1: Where the commute logic lives

Deciding who travels where, by when, combining travel estimates and line status, and computing
the leave time is logic that no provider owns. Three places for it:

| Option                                       | How                                                                                                                                                                                                                                                                                                                                         | For                                                                                                                                                               | Against                                                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Core commute service** (recommended)    | A core service like timers: owns commuters, places, patterns and today's plan (`commute` state), asks providers for estimates through capability queries, and computes leave times. Providers stay provider-specific: Home Assistant for driving and calendars, a transit provider plugin per region (TfL first). The Commute element is T1 | Fits the design: core owns state, widgets bind to capabilities, providers are swappable. Overrides are core commands, so MQTT and (v2) voice can reach them later | Grows the core. Needs new capability queries in the SDK and a design section                                                                                                           |
| B. A "Commute" plugin consuming capabilities | A datasource plugin that consumes `calendar.events` and travel providers and provides an enriched `travel.time`                                                                                                                                                                                                                             | Keeps the core small                                                                                                                                              | Today's overrides would be authoritative state held by a plugin (design 5.1 forbids). Plugin-to-plugin data flows are not designed yet. Settings and commands would be plugin-specific |
| C. All in Home Assistant                     | Template sensors and automations in Home Assistant compute today's destination, leave time and status; the hub shows richer `travel.time` sensors (person, leave by, status text)                                                                                                                                                           | Least hub code; uses a household's Home Assistant skills                                                                                                          | Configuration lives in YAML outside the hub's settings; hard to change on the screen ("Working from home today"); not provider-neutral; each household rebuilds it                     |

**Recommendation: A.** This document then becomes the source for a design section ("4.x
Commute"), an ADR for the new capability queries, additions to the Home Assistant plugin
document and a document for the first transit provider plugin (TfL).

### D2: Identifying the person

"Which person" can mean two different things:

1. **Whose commute is this?** Each commuter is configured household data: a display name, an
   initial or icon and a colour (as calendars have, design 8.3, so children who cannot read can
   tell them apart), their places, pattern and travel modes, and optionally their Home Assistant
   `person` entity.
2. **Who is standing at the screen?** Recognising a face, phone or voice to show only that
   person's commute.

**Recommendation: only the first.** It is configuration like a calendar's name, not a profile:
everyone sees every commuter, nothing on the hub changes depending on who is looking, and no
login is tied to a person, so design 1 and 5.2 still hold, with one clarifying sentence that a
commuter is display data. The second would need profiles and biometrics, which the design rules
out, and is unnecessary: a household has few commuters, and the element shows at most a few
rows, soonest leave time first.

The optional `person` entity lets the element hide a commuter once they have left home (state
no longer `home`) or reached the work zone, so the list shrinks through the morning. Only that
home or not-home state is used, never coordinates.

### D3: Where and when (the schedule)

The place and arrival time change from day to day. Possible sources, which can be layered:

| Source                      | How                                                                                                                                                                                                                                                                | Effort for the family                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Weekly pattern              | Per commuter and weekday: a place (or "no commute") and arrive-by time, set in hub settings. For example Mon, Tue, Thu at the office for 09:00; Wed and Fri at home                                                                                                | Once, then only for changes                    |
| Today's override on the hub | Tap a commuter's row: **Working from home today**, **Different place…**, **Arrive by…**, **Not today**. Applies to today only, then the pattern resumes                                                                                                            | One or two taps, in the kitchen                |
| Work calendar               | Events on a chosen calendar mark the day: an event whose title or location matches a place's name or alias (for example "Reading office") sets the place, and its start time (less a margin) the arrive-by time. Keywords such as "WFH" or "Leave" mean no commute | None, if the person already keeps the calendar |
| Home Assistant helpers      | An `input_select` per person (Office, Home, Client…) set from the phone through the Home Assistant app, read as an override                                                                                                                                        | One tap on the phone                           |
| MQTT command                | `commute.set` over MQTT, so a Home Assistant automation or phone shortcut can set the day                                                                                                                                                                          | Depends on the automation                      |

Precedence, highest first: today's override (from the hub, or MQTT if exposed) → calendar match
→ weekly pattern. The element says where the day's plan came from when it is not the pattern
("from calendar").

**Recommendation:** weekly pattern plus today's override on the hub in v1; calendar matching as
an opt-in per commuter in v1, for commuters whose calendars carry the information (see
[questions](#questions-for-the-maintainer)); Home Assistant helpers and MQTT later. Work calendars are
never shown: only the derived place and time are used, never event titles.

### D4: Places

A **place** is a named destination: a name ("Canary Wharf office"), optional aliases for calendar
matching, and a location in a form every chosen provider accepts.

- **Driving through Waze:** coordinates or a Home Assistant `zone` (addresses currently fail).
- **Driving through Google:** an address, coordinates or a zone.
- **Transit providers:** a stop or station chosen in settings from the provider's own search (for
  TfL, a StopPoint id), or coordinates where the provider accepts them.

**Recommendation:** each place stores coordinates (picked from a Home Assistant zone, or entered),
plus an optional transit stop for transit. The hub never geocodes addresses itself (that would be
another external service); free text from a calendar that matches no place shows "Unknown place"
and no estimate. The origin is home: Home Assistant's `zone.home`, or coordinates set once in
settings.

### D5: Travel modes and providers

| Mode             | Provider (recommended)                                                                                                                                                                                   | Alternative                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Car              | Home Assistant, Waze action (free; coordinates or zones)                                                                                                                                                 | Google action (handles addresses; needs billing)                    |
| Public transport | A **transit provider plugin** for the region: an arrive-by journey for the leave time and the lines used, and the status of those lines. TfL first (Journey Planner with `timeIs=Arriving`, Line Status) | Google transit action (duration only, no lines)                     |
| Line status only | The transit provider plugin                                                                                                                                                                              | Home Assistant line status sensors (for example London Underground) |
| Walk or cycle    | A fixed duration per place set in settings; traffic does not change it                                                                                                                                   | A transit provider that routes walking and cycling (TfL does)       |

A commuter's day has one mode, set in the pattern (with override), not a comparison of all modes.

**Recommendation:** Waze through Home Assistant for driving, and a transit provider plugin per
region for transit and status, starting with TfL. In London, a TfL plugin is preferred to Home
Assistant's London Underground sensors because one integration then gives both the journey (with arrive-by and the lines it uses) and the status of
exactly those lines, including the Elizabeth line, without per-line sensor setup in Home
Assistant.

### D6: New capabilities and Home Assistant plugin changes

Option A needs on-demand estimates for any origin, destination and time, which sensors cannot
give.

- **`travel.estimate`** (query, ADR-020): origin, destination, mode, and `arriveBy` or
  `departAt` → duration, typical duration where known (Google `static_duration`, or the provider's
  history), departure time, a short route summary and, for transit, the lines used. Provided by
  Home Assistant (Waze or Google actions) and transit provider plugins (TfL first).
- **`transit.status`** (state): lines with status in words, severity and reason. Provided by
  transit provider plugins, and by Home Assistant line status sensors.
- `travel.time` stays as it is for fixed sensors; a household that wants only that keeps working.

The Home Assistant plugin is read-only today and "calls no services". Calling
`waze_travel_time.get_travel_times` or `google_travel_time.get_transit_times` is a query action
that changes nothing in the house, but it is still a service call. **Recommendation:** allow the
Home Assistant plugin an explicit allowlist of response-only actions for `travel.estimate`,
recorded in its document and approved by the maintainer; no other action is reachable this way.

### D7: When to ask, and how often

Estimates cost requests (Google bills beyond 5,000 a month; Waze is unofficial and should be
used gently; transit APIs have their own limits, and TfL's allows far more than needed). Ask only in a **window before the leave time**:

- From 2 hours before the arrive-by time until the commuter leaves (D2) or the arrive-by time
  passes: every 10 minutes, then every 3 minutes in the last 30 minutes before the leave time.
- Line status: every 2 minutes while any commuter's window is open, otherwise every 15 minutes
  (it may also feed a future status element).
- About 30 to 40 estimates per commuter per working day; two driving commuters stay inside
  Google's free tier.

The leave time is recalculated on every estimate: arrive-by minus duration minus a per-commuter
**getting-out-the-door buffer** (default 5 minutes). For transit, the provider's arrive-by journey gives
the departure time directly; the buffer still applies.

### D8: What the Commute element shows

- One row per commuter with a commute today, ordered by leave time; commuters without a commute
  today show one short line ("Working from home"), or are hidden (setting).
- **Leave by** in the largest type, with "in 12 min" relative time; at the leave time "Leave
  now"; after it "Leave now · 3 min late", stated in words, not only by colour (design 8.1).
- Travel time with mode icon and text ("Tube 41 min"), and "n min slower than usual" as today.
- Disruption on the commuter's own lines, in words: "Minor delays: Jubilee". Good service on all
  of them is shown as nothing (quiet when fine).
- Tapping a row opens the Commute widget: route summary, each line's status and reason, the
  provider and its age, any attribution the provider requires (TfL's "Powered by TfL Open Data"), and the **today's override** controls in the adult zone.
- A degraded provider shows the last estimate with its age (design 9); with no estimate the row
  shows the plan without a leave time ("Canary Wharf by 09:00 · no estimate").

### D9: Reminders

Optionally raise a `notice` notification ("Alex: leave in 5 minutes for Canary Wharf · Jubilee
minor delays") at a set time before the leave time, and a sound if the commuter wants one. This
reuses core notifications (design 4.4).

**Recommendation:** off by default; per commuter; v1 only if the maintainer wants it.

### D10: Commands and exposure

| Command         | Arguments                                                                                      | Suggested exposure                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `commute.set`   | `commuter`, and one of `place`, `none` (no commute), `arriveBy`, `mode`; applies to today only | `ui` in v1. MQTT later for phone shortcuts and automations (needs the maintainer's approval) |
| `commute.clear` | `commuter`                                                                                     | `ui`                                                                                         |

None needs local confirmation. Both change only what the hub shows.

## Privacy

A kitchen screen is seen by visitors. Commutes reveal when the house will be empty and where
people work.

- **Show only what is needed:** names, place names chosen by the family ("Office", not an
  address), times and status. No maps and no coordinates.
- **Calendars:** only the derived place and time; no event titles or descriptions on screen or in
  logs.
- **Location:** only a person's home or not-home state; never coordinates, history or where they
  are now.
- **MQTT:** nothing about commuters is published in v1. Exposing leave times to Home Assistant
  (which already has the data) would be a separate decision.
- **Optional night or visitor mode:** the element can be set to show nothing until a set time
  each morning.
- Logs record provider, timings and errors, never places, names or routes.

## Failure behaviour

| State      | Examples                                                                                                            | Behaviour                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | A provider unreachable or slow; Waze rejecting a destination; a transit provider rate-limited; calendar unavailable | Each row shows the last estimate with its age, or the plan without a leave time; status shows "Line status unavailable". Calendar failure falls back to the pattern |
| `down`     | A transit provider's key rejected; Google key without billing; Home Assistant action not allowed                    | That provider reports `down` with a reason in settings; rows using it show "no estimate". Other commuters are unaffected                                            |

- An estimate is never invented: without one there is no leave time.
- A place a provider cannot route to (for example a Waze address) is flagged in settings when it
  is saved, with a test estimate, not first discovered at 07:50.

## Investigation tasks

| #   | Task                                                                                                                                                                                                                         | Why                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| I1  | Run `waze_travel_time.get_travel_times` and `google_travel_time.get_transit_times` against a household's Home Assistant (with permission; query actions only) for a real commute; record response shape and latency          | D5, D6; confirms the action route |
| I2  | Check the Waze address failure's status, and whether zones and coordinates work reliably in the household's region                                                                                                           | D4, D5                            |
| I3  | Register a TfL `app_key`; query Journey Planner with `timeIs=Arriving` for a real commute and Line Status for its lines; confirm the lines used appear in the legs and the current licence terms, attribution and rate limit | D5; the TfL plugin's shape        |
| I4  | Check whether Home Assistant's London Underground integration covers the Elizabeth line, and its update interval                                                                                                             | D5 alternative                    |
| I5  | Inspect a household's Home Assistant (read-only) for `person` entities, zones, calendars and any existing travel-time sensors                                                                                                | D2, D3, D4                        |
| I6  | Estimate request volume and cost for a household's commuters with the D7 window; confirm Google's current free tier if Google is used                                                                                        | D5, D7                            |
| I7  | Check how the core's `widgets` and `settings` state would hold commuters, places and patterns, and how the Commute element moves from `travel.time` to the new service without breaking the current element                  | D1                                |

## Questions for the maintainer

1. Who commutes, and how (car, tube, rail, bike, a mix)? Do children's school runs count?
2. How does each person's place and time change: a regular weekly pattern, a work calendar, or
   decided on the day? Which calendars hold it, and could an event title or location identify
   the place?
3. Which places: a short list of offices and sites, or anywhere?
4. Should a commuter disappear once they have left home (needs their Home Assistant `person`
   entity), or stay until their arrival time?
5. Is a reminder notification before the leave time wanted (D9)?
6. Is a Google Cloud key with billing acceptable, or should driving stay on Waze (free,
   unofficial, coordinates only)?
7. Should setting the day from a phone (MQTT or a Home Assistant helper) be in v1?
8. Are evening return times ("Sam home about 18:40") wanted? Not recommended for v1: it needs
   live location and says more about people's movements.

## Decisions

| #   | Decision                               | Recommendation                                                                                                                                                |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Where the commute logic lives          | A core commute service and T1 element; provider plugins for travel and transit                                                                                |
| D2  | Identifying the person                 | Commuters as configured display data (name, initial, colour, optional `person` entity); no recognition of who is at the screen                                |
| D3  | Where and when                         | Weekly pattern plus today's override on the hub; calendar matching opt-in per commuter; phone and MQTT later                                                  |
| D4  | Places                                 | Named places with coordinates (from a zone or entered) and an optional transit stop; no geocoding by the hub                                                  |
| D5  | Modes and providers                    | Waze through Home Assistant for driving; a transit provider plugin per region for transit and line status, TfL first; fixed durations for walking and cycling |
| D6  | Capabilities and Home Assistant plugin | New `travel.estimate` query and `transit.status` capability; `travel.time` kept; Home Assistant plugin allowed an allowlist of response-only actions          |
| D7  | Request schedule                       | Only in a window before each leave time; leave time recalculated on each estimate with a per-commuter buffer                                                  |
| D8  | Element content                        | Leave-by first, travel time, disruption on own lines in words; overrides in the widget                                                                        |
| D9  | Reminders                              | Optional per commuter, off by default                                                                                                                         |
| D10 | Commands                               | `commute.set` and `commute.clear`, UI-only in v1                                                                                                              |

## Manifest summary

Provisional, for the recommended option A. There is no single "commute" plugin in it.

| Plugin                            | Kinds        | Provides                                                                 | Network                                             | Runtime libraries |
| --------------------------------- | ------------ | ------------------------------------------------------------------------ | --------------------------------------------------- | ----------------- |
| Transit provider (new; TfL first) | `datasource` | `travel.estimate` (transit, walking, cycling), `transit.status`          | The provider's API only (for TfL, `api.tfl.gov.uk`) | None (`fetch`)    |
| Home Assistant (extended)         | `datasource` | Adds `travel.estimate` (driving through Waze or Google response actions) | Unchanged                                           | Unchanged         |

Credentials: a transit provider's key (TfL's `app_key`) is a credential under ADR-014 (sent only in `hello`, never
logged). A Google key, if used, stays in Home Assistant, not the hub.

## Configuration

Provisional. Core settings (behind the settings PIN), per D1:

- **Home:** a Home Assistant zone or coordinates.
- **Places:** name, aliases, coordinates or zone, optional transit stop.
- **Commuters:** name, initial or icon, colour, optional Home Assistant `person` entity, default
  mode, getting-out buffer, weekly pattern (per weekday: place or none, arrive-by time, mode),
  optional calendar and matching rules, optional reminder.
- **Element:** show or hide commuters without a commute today; hide until a time each morning.

Transit provider instance (TfL): `app_key` (credential), modes to include in status.

## Future work

- Evening return estimates (question 8).
- Further transit providers: a generic GTFS and GTFS-Realtime provider, and regional APIs such as
  National Rail (Darwin or the Rail Data Marketplace).
- School runs as a commute with a different element style.
- Voice in v2: "is the Jubilee line running?", "I'm working from home today".
- Publishing leave times to Home Assistant over MQTT.

## Definition of done

Provisional; refined when the document is approved.

- [ ] Investigation tasks I1 to I7 done and recorded here.
- [ ] Questions for the maintainer answered; decisions D1 to D10 settled.
- [ ] Plugin document approved; design section, capability catalog, ADR for `travel.estimate` and
      `transit.status`, Home Assistant plugin document and the first transit provider's plugin document (TfL) updated
      or created.
- [ ] Each commuter with a commute today shows a leave time from a live estimate, recalculated
      in the window, with disruption on their own lines in words.
- [ ] Today's override on the hub changes the plan for today only.
- [ ] Calendar matching (if chosen) sets place and time without showing event details.
- [ ] Provider failures show last-known estimates with their age; nothing invents a leave time.
- [ ] Provider attribution shown where the provider requires it; no keys in logs, fixtures or the renderer.
- [ ] Tests cover the schedule precedence, leave-time arithmetic across a daylight-saving change
      (Temporal, ADR-007), and recorded provider responses.
