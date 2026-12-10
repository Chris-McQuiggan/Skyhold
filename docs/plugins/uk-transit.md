# UK Transit Plugin (National Rail and TfL)

The canonical requirements are in [the design](../skyhold.md#81-ambient-view); this document
adds provider-specific detail. Keep shared capability contracts provider-neutral; put only this
provider's behaviour here.

## Purpose

Shows, for public transport in London and on National Rail in Great Britain:

- **line status:** whether the chosen lines have delays or closures;
- **live departures:** the next trains from chosen stations, from chosen platforms only where
  platforms are given.

Both appear in the Commute element, which gains pages for travel times, line status and live
departures. The pages and their settings are shared UI bound to capabilities, so they are in
[ADR-034](../adr/ADR-034-commute-pages-and-departures.md), not here.

This plugin does not plan journeys or work out when to leave. Those stay in the
[Commute investigation](commute.md); journey estimates could be added here if that is approved.

## Status

Built: TfL and the Commute pages are v1; National Rail is v2 and does nothing until its URLs and
keys are set. Its connections are checked live; National Rail boards and status are not. See
[implementation notes](#implementation-notes) and
[ADR-034](../adr/ADR-034-commute-pages-and-departures.md).

## Decisions

| #   | Decision                                                          | Decision                                                                                                                                                                                                                                                                      |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | One plugin, or one for each service                               | **Approved.** **One plugin with two sources**, TfL and National Rail. They share one settings list and one connection card. Each source is optional and fails alone. This replaces the Commute investigation's "each would be its own provider plugin" for these two services |
| D2  | Where National Rail status comes from                             | **Approved:** National Rail's own Knowledgebase feeds when their keys are set, because they are more granular, falling back to TfL's `national-rail` mode. An XML parser with a permissive licence may be added                                                               |
| D3  | What "line" means on National Rail                                | **Approved:** a route where National Rail names one, and every train company as well. Where both exist, the administrator may add either or both, and choose between them in a Commute app                                                                                    |
| D4  | Where Elizabeth line and Overground departures come from          | **Approved.** **Each board's station names its service**, as a prefix on its id: `tfl:` or `nr:`                                                                                                                                                                              |
| D5  | Trains with no platform yet, on a board limited to some platforms | **Approved:** hidden, so only the chosen platforms are ever shown, with a count ("3 more without a platform yet"). A board can be set to list them instead, marked "Platform not known". National Rail often gives a platform only shortly before departure                   |
| D6  | A TfL key                                                         | **Approved.** **Optional.** Requests without one worked when tested; a free key gives a known limit                                                                                                                                                                           |
| D7  | Buses                                                             | **Approved.** **Not in v1.** Trains, Tube, DLR, trams, Overground and Elizabeth line only                                                                                                                                                                                     |
| D8  | Where lines, stations and platforms are set up                    | **Approved:** in this plugin instance's settings, which say what it provides. A Commute app then chooses, for each page, sources and items ([ADR-034](../adr/ADR-034-commute-pages-and-departures.md#commute-apps-on-the-admin-remote))                                       |
| D9  | Travel times from this plugin                                     | **Approved:** not from this plugin. They stay with Home Assistant                                                                                                                                                                                                             |

## Manifest summary

| Field             | Value                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kinds             | `datasource`                                                                                                                                                   |
| Provides          | `transit.status`, `transit.departures` ([ADR-034](../adr/ADR-034-commute-pages-and-departures.md#capabilities))                                                |
| Consumes          | None                                                                                                                                                           |
| Command requests  | None. Read-only                                                                                                                                                |
| Network           | `api.tfl.gov.uk`, and the Rail Data Marketplace (`api1.raildata.org.uk`) when one of its keys is set                                                           |
| Storage           | None. Last-known data is kept by the core                                                                                                                      |
| Runtime libraries | [`@rgrove/parse-xml`](https://github.com/rgrove/parse-xml) (ISC, no dependencies), for this plugin only, registered in [dependencies.yml](../dependencies.yml) |

## User experience

- **Line status page:** each chosen line with its colour, its name and its status in words.
- **Departures page:** each chosen board with its name and its next trains: time, destination,
  platform, and "On time", "Expected 08:14", "Delayed" or "Cancelled" in words.
- Nothing is sent to TfL or National Rail about people, only the configured lines and stations.
  A board reveals which station the household uses to anyone in the kitchen; its name is free text,
  so it can be neutral ("Trains").

## Configuration

Per plugin instance, on its card on the admin remote's Configuration page. One instance normally
serves every Commute app. Each key and its URL are set together in **Connection and keys**
([connections](#connections-on-the-admin-remote)).

Credentials (ADR-014; sent only in `hello`, never logged):

- `railKey`: the consumer key of the **Live Departure Board** product on the
  [Rail Data Marketplace](https://raildata.org.uk/). Needed only for National Rail boards.
  Other products have their own keys, which this one does not accept.
- `serviceIndicatorKey`: the key of the **Knowledgebase National Service Indicator** product. Optional.
  Without it, train company status comes from TfL and routes are not offered.
- `incidentsKey`: the key of the **Knowledgebase Incidents** product. Optional; adds the reason for a
  disruption.
- `stationsKey`: the key of the **Knowledgebase Stations** product. Optional; used only by the
  admin remote's station search, to find National Rail stations by name
  ([settings form](#settings-form)).
- `tflKey`: TfL `app_key`. Optional (D6).

Required: none.

Optional:

- `railBoardUrl`: either of the product's URLs from its **Specification** tab, because its path
  carries a product version. Everything from `/LDBWS` on, placeholder included, is dropped, so
  `https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120/GetDepartureBoard/{crs}`
  can be pasted as listed. Only `https://api1.raildata.org.uk` is accepted. Needed with `railKey`.
- `serviceIndicatorUrl`: the feed's URL, such as
  `https://api1.raildata.org.uk/1010-knowlegebase-national-service-indicator-xml-feed2_0/4.0/serviceindicators.xml`
  (the product's spelling). The product also lists `serviceindicators-{TOC}.xml`, one company's
  file; it is taken as `serviceindicators.xml`, which has every company. Needed with
  `serviceIndicatorKey`.
- `incidentsUrl`: the feed's URL,
  `https://api1.raildata.org.uk/1010-knowlegebase-incidents-xml-feed1_0/incidents.xml`. Needed with
  `incidentsKey`.
- A URL that still has a placeholder (`{…}`) that is not dropped as above is refused, rather than
  requested as typed.

- `lines`: what to provide as line status, in order. Each is an id, or an object with `id` and an
  optional `name` and `colour`:

| Kind          | Id                                                   | Needs                                                   |
| ------------- | ---------------------------------------------------- | ------------------------------------------------------- |
| TfL line      | `jubilee`, `elizabeth`, `dlr`, `mildmay`             |                                                         |
| Train company | `nr:SW` (two-letter company code)                    |                                                         |
| Route         | `nr:SW/Alton Line` ([routes](#routes-and-companies)) | `serviceIndicatorKey`, or it shows its company's status |

- `allCompanies`: provide every train company as a line too, after `lines`. Default `false`.
- `boards`: departure boards to provide, in order, at most 20:

| Field             | Meaning                                                                                   | Default      |
| ----------------- | ----------------------------------------------------------------------------------------- | ------------ |
| `id`              | Distinct id, kept when the name changes, because apps refer to it                         | Required     |
| `name`            | Shown as the board's heading                                                              | Station name |
| `station`         | `tfl:` and the stop id (`tfl:940GZZLUWLO`), or `nr:` and the CRS code (`nr:WAT`)          | Required     |
| `platforms`       | Platforms to show, as written on the platform (`["1", "2a"]`). Empty shows every platform | `[]`         |
| `direction`       | TfL only: text the platform name must start with, such as `Westbound`                     | None         |
| `lines`           | TfL only: line ids to show. Required for Overground and Elizabeth line stations           | Every line   |
| `callingAt`       | National Rail only: CRS code of a station the train must call at                          | None         |
| `unknownPlatform` | `hide` or `show` trains with no platform yet (D5); applies only when `platforms` is set   | `hide`       |
| `walkMinutes`     | Leaves out trains that depart sooner than this                                            | `0`          |

```jsonc
{
	"instanceId": "uk-transit",
	"plugin": "uk-transit",
	"settings": {
		"lines": ["jubilee", "elizabeth", "nr:SW", "nr:SW/Alton Line"],
		"boards": [
			{
				"id": "tube-west",
				"name": "Waterloo, Jubilee westbound",
				"station": "tfl:940GZZLUWLO",
				"platforms": ["5"],
				"lines": ["jubilee"],
			},
			{
				"id": "trains",
				"station": "nr:VXH",
				"platforms": ["7", "8"],
				"callingAt": "CLJ",
			},
		],
	},
}
```

The instance's settings are in `config.jsonc`, so everything here can be set on the admin remote's
Configuration page or by hand. Station ids are typed; searching is [future work](#future-work).

Platforms compare without regard to case or spaces, and whole (`1` does not match `10` or `1a`).
Choices are used exactly: an unknown line or a platform with no trains is reported or left
empty, and never replaced with something else.

`defaultSettings` is `{ "lines": [], "allCompanies": false, "boards": [] }`, and `credentials` is
`["railKey", "serviceIndicatorKey", "incidentsKey", "stationsKey", "tflKey"]`. With no lines or boards, the instance
is healthy, provides empty lists and makes no requests.

## Integration

Rows marked **Observed** were seen in responses from the live API,
without a key, at about 03:50 UTC on a Sunday, when little was running.

### TfL

[Unified API](https://api.tfl.gov.uk/) ([OpenAPI document](https://api.tfl.gov.uk/swagger/docs/v1)).

| Use                                       | Request                                                    | Notes                                                                                                                                                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Line status                               | `GET /Line/{ids}/Status?detail=false`                      | One request for every line, at most 20 ids each. **Observed:** works for Tube, Elizabeth line, Overground and train companies together; responses may be cached for up to 60 s                                                    |
| Train companies                           | `GET /Line/Mode/national-rail/Status`                      | **Observed:** 25 companies. Used to list ids; their status comes with the request above                                                                                                                                           |
| Departures: Tube, DLR and trams           | `GET /StopPoint/{id}/Arrivals`                             | **Observed** for the Tube: `lineId`, `platformName` ("Eastbound - Platform 6"), `destinationNaptanId`, `towards`, `expectedArrival`, `direction`. Arrival predictions, so no timetable and no cancellations                       |
| Departures: Overground and Elizabeth line | `GET /StopPoint/{id}/ArrivalDepartures?lineIds={ids}`      | Documented: scheduled and estimated departure, `platformName`, `departureStatus` (`OnTime`, `Delayed`, `Cancelled`, `NotStoppingAtStation`) and `cause`. **Observed:** valid, but empty at that hour, so the content is unchecked |
| Finding a station                         | `GET /StopPoint/Search/{name}`, then `GET /StopPoint/{id}` | **Observed:** search gives an interchange (`HUBPAD`), and arrivals for an interchange are empty. Configuration uses the station inside it (`940GZZLUPAC`, `910GPADTLL`). An interchange may hold two Tube stations                |

Rules:

- A train that ends at the board's station is an arrival, not a departure, and is left out.
- `expectedArrival` is shown as the departure time, with minutes counted down by the UI.
- **A line may have several statuses at once.** Observed: the Elizabeth line had both a part closure
  and "Service Closed", each with validity periods, and the part closure had `isNow: false` although
  the time was inside its range. An hour later the part closure was the line's only status, still with `isNow: false` while in force,
  so `isNow` cannot be relied on. The status is the most severe that has no period, or has one that
  contains the present time or has `isNow: true`; with none, it is `unknown`. `detail` joins the reasons of those used, leaving
  out any that is only a link (**observed** for train companies).
- **Severity** maps by `statusSeverity`, agreeing with the Home Assistant plugin's wording map:

| TfL severity                                                             | `transit.status`  |
| ------------------------------------------------------------------------ | ----------------- |
| 10 Good Service, 18 No Issues                                            | `good`            |
| 9 Minor Delays                                                           | `minor-delays`    |
| 6 Severe Delays                                                          | `severe-delays`   |
| 7 Reduced Service, 14 Change of frequency                                | `reduced-service` |
| 3 Part Suspended                                                         | `part-suspended`  |
| 2 Suspended                                                              | `suspended`       |
| 5 Part Closure, 11 Part Closed                                           | `part-closure`    |
| 1 Closed, 4 Planned Closure, 16 Not Running                              | `closed`          |
| 0 Special Service, 8 Bus Service, 15 Diverted                            | `special-service` |
| 12 Exit Only, 13 No Step Free Access, 17 Issues Reported, 19 Information | `information`     |
| 20 Service Closed                                                        | `service-closed`  |
| Any other                                                                | `unknown`         |

### National Rail

Live Departure Board (Darwin LDBWS as JSON), published by the Rail Delivery Group on the
[Rail Data Marketplace](https://raildata.org.uk/dataProduct/P-d81d6eaf-8060-4467-a339-1c833e50cbbe/overview)
([OpenAPI document](https://realtime.nationalrail.co.uk/LDBWS/static/ldbws.json)).

`GET {railBoardUrl}/LDBWS/api/20220120/GetDepartureBoard/{CRS}`, with the key in an `x-apikey` header
and `numRows`, `timeWindow`, `filterCrs` and `filterType=to`.

- The fields used are `std`, `etd`, `platform`, `destination` (with `via`), `operator`,
  `isCancelled`, `cancelReason`, `delayReason`, `serviceID`, `serviceType`, `generatedAt` and
  `platformAvailable`. Only `trainServices` are read; replacement buses are in `busServices` (future
  work).
- The API has no platform filter, so the plugin filters. It asks for more rows than it shows,
  because a busy station's next trains may all be on other platforms.
- `std` and `etd` are local times without a date, or words such as "On time", "Delayed" and
  "Cancelled". Times are resolved in `Europe/London` against `generatedAt` with Temporal, rolling
  over midnight, and published as instants. An unknown word gives no expected time.
- "Delayed" without a time is shown as that; no time is estimated.
- When `platformAvailable` is false, the station publishes no platforms. A board limited to some
  platforms then reports that instead of looking empty.

### Routes and companies

The [Knowledgebase feeds](https://www.nationalrail.co.uk/developers/knowledgebase-data-feeds/) are XML,
described by RSPS5050 P-03-00, sections 9 and 10. Each is polled every 5 minutes, as
National Rail recommends.

| Feed                            | Fields used                                                                                                                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| National Service Indicator v4.0 | For each company: `TocCode`, `TocName`, `Status` in words ("Good service", "Minor delays on all routes"). For each of its disrupted **service groups**: `GroupName` (such as "Cambridge Route"), `CurrentDisruption` (an incident number), `CustomDetail` |
| Incidents v5.0                  | `IncidentNumber`, `Summary`, `Planned`, `ClearedIncident`, `ValidityPeriod`, `AffectedOperator` and `RoutesAffected` (free text)                                                                                                                          |

- **Company:** its `Status` words map onto `transit.status`, with "on all routes" and the like ignored.
  Words not recognised give `unknown`, with the words as `detail`.
- **Route:** a `GroupName` of one company. As described, the feed lists a group only while it is
  disrupted, and gives no full list of routes and no severity for each (check 6). So:
  - a route is provided when its name is in `lines`, matched without regard to case;
  - a listed route takes its company's status, or `information` when the company's is `good` or
    `unknown`, with the incident's summary as `detail`;
  - an unlisted route is `good` only when check 6 confirms the meaning, the feed is current and the
    company is in it. Otherwise it is `unknown`. Good service is never assumed.
- **Incidents** that are cleared or outside their period are ignored. `RoutesAffected` is free text, so it
  is shown and never matched to a route.
- **Fallback to TfL (D2):** without a key, or when the feed has failed for 10 minutes, a company takes
  its status from TfL. TfL has no route status (its 69 South Western Railway route sections,
  **observed**, carry none), so a route then shows its company's status, marked `scope: "operator"` and
  worded "Whole company" on screen. A table in the plugin maps company codes to TfL line ids.
- A document with a `DOCTYPE` or over 8 MB is refused before parsing. HTML in text is removed.

Other National Rail sources were considered. The Disruptions API is by station and no schema with routes was
found for it, and live departures show only the trains themselves.

### Requests

| Data                         | Every | Reason                                                          |
| ---------------------------- | ----- | --------------------------------------------------------------- |
| Line status                  | 120 s | One request; TfL caches for up to 60 s                          |
| TfL board                    | 30 s  | One for each distinct station and lines; boards share responses |
| National Rail board          | 60 s  | One for each distinct station and `callingAt`                   |
| Service indicator, incidents | 300 s | National Rail's recommendation                                  |

One National Rail board makes about 40,000 requests in four weeks. A failed request is retried with
increasing delay up to 5 minutes, honouring `Retry-After`. Requests time out after 10 s, and
responses over 2 MB (8 MB for Knowledgebase feeds) are refused. TfL's key is in the query string, so URLs are never logged.

### Terms and attribution

- **TfL:** the [Transport Data Service licence](https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service),
  summarised in the [Commute investigation](commute.md#transport-for-london-unified-api): "Powered by
  TfL Open Data", the Ordnance Survey and Geomni credit, and no logos.
- **National Rail:** the [developer guidelines](https://assets.nationalrail.co.uk/e8xgegruud3g/GEAgXQtvWvn0myHWMMk5N/45afd9a7f370135b9b399c2e2777fc0f/Developer_Guidelines_v_06-01.pdf)
  require "Powered by National Rail Enquiries".
- Sources disagree on the Live Departure Board's limit: none, or 5 million requests in four weeks.
  The schedule above is well inside both.
- **Where it is shown:** **Settings › System › Data credits** on the
  panel, not on the Commute element. The plugin publishes each source's credit with its data (ADR-034).
  TfL's terms ask for the statement, and no rule about its place was found. National Rail's guidelines
  (as excerpted from version 05-01) allow an attribution page when its data is combined with other
  feeds or is not the primary information, as here; otherwise the credit belongs beside the data.
  Version 06-01 was only partly readable, and may ask for the logo.

Credits are shown in **Settings › System › Data credits**.

## Connection probe

**Test connection** makes one read-only request per source that has its key (TfL always, as it needs
none), with the unsaved settings and keys, and reports a result for each
[connection](#connections-on-the-admin-remote). One failing does not stop the others being tested.
On the card each row tests its own connection, so only that one has its key; TfL is then tested
too, and the hub returns only the row's result. A key without its URL is reported on its connection, and nothing is
sent for it.

| Source                         | Request                                         |
| ------------------------------ | ----------------------------------------------- |
| TfL                            | `GET /Line/Meta/Modes`                          |
| National Rail, with `railKey`  | `GetDepartureBoard` for `PAD`, with `numRows=1` |
| Knowledgebase, with their keys | Each feed once, discarding the body             |

| Result                                                | Meaning                                                  |
| ----------------------------------------------------- | -------------------------------------------------------- |
| 200 from each                                         | Connected                                                |
| TfL **429** with "Invalid app_key" (**observed**)     | The TfL key is wrong. Not a rate limit                   |
| TfL 429 otherwise                                     | Too many requests; try later                             |
| National Rail 401 (**observed** without a key) or 403 | Key missing, refused, or for another product             |
| National Rail 404                                     | `railBoardUrl` is out of date, or the station is unknown |

The result names the source. Stations and lines are checked when the instance starts, not here. TfL
answers 404 for a stop it does not know (**observed**).

## Failure behaviour

| State      | Examples                                                                                                  | Behaviour                                                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `degraded` | One source unreachable, rate limited or its key refused while the other works; an unknown station or line | The other source carries on. Affected lines become `unknown` after 10 minutes; affected boards keep last-known trains with their age and a `problem` |
| `down`     | Every source in use fails; every key needed is refused                                                    | Reason shown on the admin remote. The core marks the data stale                                                                                      |

- Each line and board carries its own `updatedAt`, because the core's stale mark covers a whole
  instance and cannot say that only one source failed.
- A train whose time has passed is removed even while offline. A board with no trains left because
  its data is old says "No live departures", never "No trains".
- A refused key is not retried until the configuration changes.
- Logs record the source, HTTP status and timing; never keys, URLs, stations or lines.

## Open checks

Settled: attribution (credits in **Settings › System › Data credits**); `ArrivalDepartures` content
(records carry no line, say "Platform Unknown" until about an hour before, and cover Thameslink
without a key); `isNow` is false for a closure in force, so the dates decide. Still open:

| #   | Check                                                                                                                                   | Needs                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1   | The Live Departure Board's largest `numRows`, `platformAvailable` behaviour, and how early platforms appear                             | `railKey`                               |
| 2   | Elizabeth line `ArrivalDepartures`                                                                                                      | Elizabeth line running                  |
| 3   | Lines with several statuses during a planned closure                                                                                    | Daytime and a planned closure           |
| 4   | TfL's limit without a key, which is not documented                                                                                      | None                                    |
| 5   | `GetDepartureBoard`'s `filterCrs`: its OpenAPI text says origin or destination, while the board needs stations called at                | `railKey`                               |
| 6   | Service indicator: whether an unlisted group means good service, whether names are stable, how often companies use groups, status words | `serviceIndicatorKey`, and several days |
| 7   | Knowledgebase feed sizes against the 64 MB limit, and the Stations feed's field names and search                                        | `stationsKey`                           |

If check 5 finds that it filters on the final destination only, `callingAt` uses
`GetDepBoardWithDetails` and its calling points.

## Implementation notes

Built: settings, TfL line status and departures, National Rail departures, the Knowledgebase feeds,
the fallback to TfL, health and **Test connection**. Tests run the whole plugin against a fake
`fetch`.

- **Checked live:** TfL line status, Tube, DLR and tram arrivals, and Overground and Thameslink departures.
- **Checked live:** **Test** on each Rail Data Marketplace connection (Live
  Departure Board, National Service Indicator, Incidents), each with its own key: the requests are
  accepted. The responses' contents were not looked at.
- **Not checked live:** National Rail boards and status as shown (built from the OpenAPI document and
  RSPS5050, with fixtures written by hand), and Elizabeth line departures.
- **Unlisted routes** are `unknown` until check 6 is done.
- Stations whose id begins `910G` use `ArrivalDepartures`; all others use `Arrivals`.
- A departure in state `scheduled` (timetabled, with nothing more that is understood) shows no
  words.
- The company codes and TfL ids are in [`companies.ts`](../../plugins/uk-transit/src/companies.ts).
- Each thing requested is a job with its own schedule and back-off. Lines share one request, and boards
  of one station share one.

## Connections on the admin remote

See [ADR-031](../adr/ADR-031-admin-remote.md). Each Rail Data Marketplace product has a key and a URL
of its own, so the plugin's manifest declares five connections, and the instance's **Connection and
keys** shows each URL beside its key:

| Connection                 | Key                   | URL setting           | Origin                         |
| -------------------------- | --------------------- | --------------------- | ------------------------------ |
| Live Departure Board       | `railKey`             | `railBoardUrl`        | `https://api1.raildata.org.uk` |
| National Service Indicator | `serviceIndicatorKey` | `serviceIndicatorUrl` | `https://api1.raildata.org.uk` |
| Incidents                  | `incidentsKey`        | `incidentsUrl`        | `https://api1.raildata.org.uk` |
| Stations                   | `stationsKey`         | `stationsUrl`         | `https://api1.raildata.org.uk` |
| TfL                        | `tflKey`              | None                  |                                |

All five are optional. **Test** on Stations only checks the feed is served, without reading it, as
the full list is large. A key without its URL, or the reverse, is pointed out on its row. Each row
has its own **Test**, which tests that connection alone with its URL and key as typed: the hub
sends the plugin no other connection's URL or key. The hub refuses a URL with another origin before saving or testing it, as the
plugin does when it starts.

## Settings form

See [ADR-031](../adr/ADR-031-admin-remote.md). On the Configuration page, this plugin's settings are a form:
lines and boards are chosen from lists, and ids are never typed. The JSON stays under **Edit as JSON**,
and the URLs, which the form does not show, are kept. Searches use the instance's saved settings and
keys, so a new instance is saved first.

| Lookup (`kind`) | Offers                                                                                    | From                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `stations`      | Stations matching a name: TfL's (`tfl:`) and National Rail's (`nr:` and the CRS code)     | TfL `StopPoint/Search`, an interchange expanded into its stations; the Stations feed   |
| `tfl-stations`  | TfL's stations only, for **Search: TfL only**                                             | TfL `StopPoint/Search`                                                                 |
| `rail-stations` | National Rail stations only, for **Only trains calling at**                               | The Stations feed                                                                      |
| `lines`         | TfL's lines, every train company, and each route the National Service Indicator names now | TfL `Line/Mode`; [`companies.ts`](../../plugins/uk-transit/src/companies.ts); the feed |
| `platforms`     | The platforms a station's departures use in the next two hours, with TfL's directions     | The station's live board                                                               |
| `station-lines` | The TfL lines calling at a station, buses left out                                        | TfL `StopPoint`                                                                        |

- **Routes:** the feed names a route only while it is disrupted (check 6), so the list offers the routes
  disrupted now and says so. A route can be chosen only while it is listed, or typed under **Edit as
  JSON**.
- **National Rail stations** come from the Knowledgebase Stations feed, as XML or as the
  "NationalRail Knowledgebase Stations (JSON)" product, told apart
  by the body. For the JSON product, `stationsUrl` is its `/stations` endpoint; a URL ending
  `/stations/{crs}` or `/stations/tocs/{toc}` is taken as that. Its field names were not seen, so any
  object with a CRS code and a name is taken (check 7). Only each station's CRS code
  and name are kept, in `rail-stations.json` in the instance's data directory, for a week. Without
  its key, TfL's stations are still offered, with a note.
- **Platforms at a TfL rail station** (`910G…`) are asked for one line at a time: `ArrivalDepartures`
  refuses a request that names a line it does not time (**observed**: HTTP 400), so such lines are
  skipped.
- TfL's search leaves out stations served only by National Rail. Those are found through the Stations
  feed, as `nr:` boards.
- **Only what is set up is offered.** National Rail stations are offered only with both the Stations
  and Live Departure Board connections, as an `nr:` board needs the second; routes only with the
  National Service Indicator. The form hides **Only trains calling at** and the platform list of a
  National Rail board without them, and says when a National Rail board shows nothing for want of the
  Live Departure Board. Above the form, a list names each connection not set up, what it adds and
  where to get it, from the manifest's `purpose` and `help`, with a button that opens **Connection and
  keys**.
  With both set up, **Search** chooses TfL and National Rail, TfL only, or National Rail only.
- A source that fails is left out with a note, and the others still answer.
- A board's id is made from its station's name when it is added, and kept when it is renamed.

## Future work

- Buses, river buses and rail replacement buses.
- Station messages (`nrccMessages`), calling points and train length.
- National Rail's Disruptions API, for incidents by station.
- Journey estimates (`travel.estimate`), if the [Commute investigation](commute.md) is approved.
- Fewer requests while the display is off.

## Definition of done

TfL counts towards v1 and National Rail towards v2. Ticked items are proven by automated tests, and
several also in the real app. For National Rail, only items that do not depend on
what its live services send are ticked.

v1, TfL and the Commute pages:

- [x] D1 to D9 settled, ADR-034 accepted.
- [ ] Checks 3, 4 and 5 recorded here.
- [x] Chosen lines show their status; several statuses on one line resolve as above.
- [x] Two Commute apps show different lines and boards from one instance.
- [x] TfL boards show only their chosen platforms, including `1`, `1a` and `10`.
- [x] Delays and cancellations are in words; no time is invented.
- [x] One source failing leaves the other working, and old data shows its age.
- [x] An invalid TfL key is reported as a key problem, not a rate limit.
- [x] TfL's attribution shown in **Settings › System › Data credits**.
- [x] Tests use key-free fixtures; no keys or URLs in logs.
- [x] `apps/shell/test/plugin-manifest.test.ts` passes for the new plugin.
- [ ] Checked on the panel against a real TfL departure board.

v2, National Rail:

- [ ] Checks 2, 6, 7 and 8 recorded here.
- [x] **Connection and keys** handles several URLs, each matched to its key
      ([connections](#connections-on-the-admin-remote)).
- [ ] National Rail boards show only their chosen platforms.
- [x] Times are right over midnight and on both clock changes.
- [x] Routes and companies can both be added; a route falls back to its company's status, and says so.
- [x] XML with a `DOCTYPE` or over the size limit is refused; the parser is in the register.
- [ ] National Rail's attribution shown in **Settings › System › Data credits**.
- [ ] Fixtures are recorded from the live services, without keys.
- [ ] Checked on the panel against a real National Rail departure board.
