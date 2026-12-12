import { inProcessLauncher, createCore, type Core } from "@skyhold/core";
import type { TransitDepartures, TransitStatus } from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { board } from "../src/departures";
import {
	companyState,
	parseIncidents,
	parseIndicators,
	routeStatus,
} from "../src/knowledgebase";
import { createUkTransitPlugin } from "../src/plugin";
import { clockNear, fromBoard } from "../src/rail";
import { parseSettings, type BoardSetting } from "../src/settings";
import {
	fromArrivalDepartures,
	fromArrivals,
	lineStatus,
	platform,
} from "../src/tfl";

const NOW = Date.parse("2026-11-29T05:10:00Z");
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();

describe("settings", () => {
	it("takes lines, companies, routes and boards", () => {
		const s = parseSettings({
			lines: [
				"Jubilee",
				"nr:sw",
				{ id: "nr:SW/Alton Line", name: "Alton", colour: "#112233" },
			],
			boards: [
				{
					id: "a",
					station: "tfl:940gzzluwlo",
					platforms: [5],
					direction: "Westbound",
				},
				{ id: "b", station: "nr:vxh", callingAt: "clj", walkMinutes: 8 },
			],
			railBoardUrl:
				"https://api1.raildata.org.uk/x/LDBWS/api/20220120/GetDepartureBoard/{crs}",
		});
		expect(s.lines.map((l) => l.id)).toEqual([
			"jubilee",
			"nr:SW",
			"nr:SW/Alton Line",
		]);
		expect(s.boards[0]).toMatchObject({
			source: "tfl",
			station: "940GZZLUWLO",
			platforms: ["5"],
			unknownPlatform: "hide",
		});
		expect(s.boards[1]).toMatchObject({
			source: "nr",
			station: "VXH",
			callingAt: "CLJ",
			walkMinutes: 8,
		});
		expect(s.railBoardUrl).toBe("https://api1.raildata.org.uk/x");
	});

	it("takes each URL as the Rail Data Marketplace lists it", () => {
		const R = "https://api1.raildata.org.uk";
		const board = `${R}/1010-live-departure-board-dep1_2`;
		const nsi = `${R}/1010-knowlegebase-national-service-indicator-xml-feed2_0/4.0`;
		for (const op of ["GetDepartureBoard", "GetDepBoardWithDetails"])
			expect(
				parseSettings({
					railBoardUrl: `${board}/LDBWS/api/20220120/${op}/{crs}`,
				}).railBoardUrl,
			).toBe(board);
		// The file per company becomes the one with every company.
		for (const file of ["serviceindicators.xml", "serviceindicators-{TOC}.xml"])
			expect(
				parseSettings({ serviceIndicatorUrl: `${nsi}/${file}` })
					.serviceIndicatorUrl,
			).toBe(`${nsi}/serviceindicators.xml`);
		expect(() =>
			parseSettings({ incidentsUrl: `${R}/incidents-{version}.xml` }),
		).toThrow("placeholder {version}");
	});

	it.each([
		[{ lines: "jubilee" }],
		[{ lines: ["nr:SWX"] }],
		[{ lines: ["a/b"] }],
		[{ lines: ["jubilee", "Jubilee"] }],
		[{ boards: [{ id: "a", station: "WAT" }] }],
		[{ boards: [{ id: "a", station: "nr:WAT", callingAt: "Clapham" }] }],
		[
			{
				boards: [
					{ id: "a", station: "nr:WAT" },
					{ id: "a", station: "nr:VXH" },
				],
			},
		],
		[{ boards: [{ id: "a", station: "tfl:910GSTFD" }] }],
		// A key is only ever sent to the Rail Data Marketplace.
		[{ railBoardUrl: "https://example.com/" }],
		[{ railBoardUrl: "http://api1.raildata.org.uk/" }],
		[{ incidentsUrl: "https://api1.raildata.org.uk.example.com/" }],
		[{ serviceIndicatorUrl: "https://x@api1.raildata.org.uk/" }],
	])("refuses %j", (raw) => {
		expect(() => parseSettings(raw)).toThrow();
	});
});

describe("TfL", () => {
	const status = (statusSeverity: number, rest: object = {}) => ({
		statusSeverity,
		...rest,
	});
	const line = (...lineStatuses: object[]) =>
		lineStatus({ id: "elizabeth", name: "Elizabeth line", lineStatuses }, NOW);
	const period = (fromDate: string, toDate: string, isNow: boolean) => ({
		validityPeriods: [{ fromDate, toDate, isNow }],
	});

	it("goes by a status's dates, because isNow was seen false while one was in force", () => {
		// The shape of a real TfL answer.
		expect(
			line(
				status(5, {
					reason: "No service",
					...period("2026-11-28T04:30:00Z", "2026-11-30T01:29:00Z", false),
				}),
			),
		).toMatchObject({ status: "part-closure", detail: "No service" });
	});

	it("takes the most severe that applies, and ignores one that does not", () => {
		const later = period("2026-12-05T04:30:00Z", "2026-12-06T04:30:00Z", false);
		expect(line(status(9), status(6)).status).toBe("severe-delays");
		expect(line(status(10), status(5, later)).status).toBe("good");
		expect(line(status(5, later)).status).toBe("unknown");
		expect(
			line(
				status(
					20,
					period("2026-11-29T01:00:00Z", "2026-11-29T06:48:55Z", true),
				),
			).status,
		).toBe("service-closed");
		expect(line(status(99)).status).toBe("unknown");
		expect(line().status).toBe("unknown");
	});

	it("leaves out a reason that is only a link", () => {
		expect(
			line(status(0, { reason: "https://www.nationalrail.co.uk/x/" })),
		).not.toHaveProperty("detail");
	});

	it("reads platforms", () => {
		expect(
			[
				"Westbound - Platform 5",
				"Platform 2a",
				"B",
				"12",
				"Westbound",
				"Unknown",
				"",
				undefined,
			].map(platform),
		).toEqual([
			"5",
			"2a",
			"B",
			"12",
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	it("leaves out a train that ends at the station", () => {
		const s = fromArrivals("S", [
			{
				id: "1",
				naptanId: "S",
				stationName: "Waterloo Underground Station",
				lineId: "jubilee",
				lineName: "Jubilee",
				platformName: "Westbound - Platform 5",
				destinationNaptanId: "X",
				destinationName: "Stanmore Underground Station",
				expectedArrival: at(3),
			},
			{
				id: "2",
				naptanId: "S",
				destinationNaptanId: "S",
				destinationName: "Waterloo",
				expectedArrival: at(4),
			},
			{
				id: "3",
				naptanId: "S",
				towards: "Check Front of Train",
				expectedArrival: at(5),
			},
		]);
		expect(s.name).toBe("Waterloo");
		expect(
			s.departures.map((d) => [d.destination, d.platform, d.state]),
		).toEqual([
			["Stanmore", "5", "predicted"],
			["Check Front of Train", undefined, "predicted"],
		]);
	});

	it("maps Overground and Elizabeth line departures", () => {
		const d = (rest: object) => ({
			destinationName: "Shenfield Rail Station",
			destinationNaptanId: "X",
			platformName: "Platform 8",
			...rest,
		});
		const s = fromArrivalDepartures("S", [
			d({
				scheduledTimeOfDeparture: at(1),
				estimatedTimeOfDeparture: at(1),
				departureStatus: "OnTime",
			}),
			d({
				scheduledTimeOfDeparture: at(2),
				estimatedTimeOfDeparture: at(6),
				departureStatus: "Delayed",
				cause: "Signals",
			}),
			d({ scheduledTimeOfDeparture: at(3), departureStatus: "Delayed" }),
			d({ scheduledTimeOfDeparture: at(4), departureStatus: "Cancelled" }),
			d({
				scheduledTimeOfDeparture: at(5),
				departureStatus: "NotStoppingAtStation",
			}),
			d({ scheduledTimeOfArrival: at(5) }),
		]);
		expect(s.departures.map((x) => x.state)).toEqual([
			"on-time",
			"expected",
			"delayed",
			"cancelled",
		]);
		expect(s.departures[1]!.reason).toBe("Signals");
	});
});

describe("boards", () => {
	const setting = (rest: Partial<BoardSetting> = {}): BoardSetting => ({
		id: "b",
		source: "nr",
		station: "VXH",
		platforms: [],
		lines: [],
		unknownPlatform: "hide",
		walkMinutes: 0,
		...rest,
	});
	const train = (id: string, min: number, platform?: string) => ({
		id,
		destination: "Woking",
		state: "on-time" as const,
		scheduledAt: at(min),
		...(platform ? { platform } : {}),
	});
	const raw = (...departures: ReturnType<typeof train>[]) => ({
		departures,
		platforms: true,
	});
	const ids = (s: BoardSetting, r: ReturnType<typeof raw>) =>
		board(s, r, NOW, {}).departures.map((d) => d.id);

	it("matches platforms whole, without regard to case or spaces", () => {
		const r = raw(
			train("1", 1, "1"),
			train("1A", 2, "1A"),
			train("10", 3, "10"),
			train("2", 4, "2"),
		);
		expect(ids(setting({ platforms: ["1"] }), r)).toEqual(["1"]);
		expect(ids(setting({ platforms: ["1 a", "10"] }), r)).toEqual(["1A", "10"]);
	});

	it("hides and counts trains with no platform yet, unless the board shows them", () => {
		const r = raw(train("a", 1), train("b", 2, "7"), train("c", 3));
		const hidden = board(setting({ platforms: ["7"] }), r, NOW, {});
		expect(hidden.departures.map((d) => d.id)).toEqual(["b"]);
		expect(hidden.withoutPlatform).toBe(2);
		expect(
			ids(setting({ platforms: ["7"], unknownPlatform: "show" }), r),
		).toEqual(["a", "b", "c"]);
		expect(board(setting(), r, NOW, {})).not.toHaveProperty("withoutPlatform");
	});

	it("drops what has gone or cannot be reached, soonest first", () => {
		const r = raw(train("late", 20), train("gone", -1), train("near", 5));
		expect(ids(setting(), r)).toEqual(["near", "late"]);
		expect(ids(setting({ walkMinutes: 8 }), r)).toEqual(["late"]);
	});

	it("says when a station gives no platforms, only if platforms were chosen", () => {
		const r = { departures: [], platforms: false };
		expect(board(setting({ platforms: ["1"] }), r, NOW, {}).problem).toBe(
			"no-platforms",
		);
		expect(board(setting(), r, NOW, {}).problem).toBeUndefined();
	});
});

describe("National Rail", () => {
	const utc = (iso: string) => Date.parse(iso);

	it("reads local times over midnight and both clock changes", () => {
		expect(clockNear("00:05", utc("2026-11-29T23:50:00Z"))).toBe(
			utc("2026-11-30T00:05:00Z"),
		);
		expect(clockNear("23:55", utc("2026-11-30T00:02:00Z"))).toBe(
			utc("2026-11-29T23:55:00Z"),
		);
		// British Summer Time.
		expect(clockNear("08:04", utc("2026-07-01T06:50:00Z"))).toBe(
			utc("2026-07-01T07:04:00Z"),
		);
		// The clocks go forward: 02:10 is ten minutes after 00:59.
		expect(clockNear("02:10", utc("2026-03-29T00:59:00Z"))).toBe(
			utc("2026-03-29T01:10:00Z"),
		);
		// The clocks go back: 01:15 happens twice.
		expect(clockNear("01:15", utc("2026-10-25T00:10:00Z"))).toBe(
			utc("2026-10-25T00:15:00Z"),
		);
		expect(clockNear("01:15", utc("2026-10-25T01:10:00Z"))).toBe(
			utc("2026-10-25T01:15:00Z"),
		);
		expect(clockNear("On time", NOW)).toBeNull();
	});

	it("maps a board in its documented form, and invents no time", () => {
		const to = (locationName: string, via?: string) => [{ locationName, via }];
		const s = fromBoard(
			{
				generatedAt: "2026-11-29T05:10:00+00:00",
				locationName: "Vauxhall",
				platformAvailable: true,
				trainServices: [
					{
						std: "05:12",
						etd: "On time",
						platform: "7",
						destination: to("Woking", "via Surbiton"),
						operator: "South Western Railway",
						serviceID: "1",
					},
					{
						std: "05:14",
						etd: "05:20",
						destination: to("Guildford"),
						delayReason: "Signals",
						serviceID: "2",
					},
					{
						std: "05:16",
						etd: "Delayed",
						destination: to("Epsom"),
						serviceID: "3",
					},
					{
						std: "05:18",
						etd: "Cancelled",
						isCancelled: true,
						cancelReason: "Crew",
						destination: to("Dorking"),
						serviceID: "4",
					},
					{
						std: "05:22",
						etd: "No report",
						destination: to("Alton"),
						serviceID: "5",
					},
					{ destination: to("Vauxhall"), serviceID: "6" },
				],
			},
			NOW,
		);
		expect(s.name).toBe("Vauxhall");
		expect(s.departures.map((d) => [d.state, d.expectedAt, d.reason])).toEqual([
			["on-time", "2026-11-29T05:12:00.000Z", undefined],
			["expected", "2026-11-29T05:20:00.000Z", "Signals"],
			["delayed", undefined, undefined],
			["cancelled", undefined, "Crew"],
			["scheduled", undefined, undefined],
		]);
		expect(s.departures[0]).toMatchObject({
			via: "via Surbiton",
			platform: "7",
		});
	});
});

const INDICATORS = `<?xml version="1.0"?><NSI xmlns="http://x"><TOC><TocCode>SW</TocCode><TocName>South Western Railway</TocName><Status>Minor delays on all routes</Status><ServiceGroup><GroupName>Alton Line</GroupName><CurrentDisruption>ABC</CurrentDisruption><CustomDetail>Read about this</CustomDetail></ServiceGroup></TOC><TOC><TocCode>TL</TocCode><TocName>Thameslink</TocName><Status>Good service</Status></TOC></NSI>`;
const INCIDENTS = `<Incidents xmlns:c="http://y"><PtIncident><IncidentNumber>ABC</IncidentNumber><ValidityPeriod><c:StartTime>2026-11-29T00:00:00Z</c:StartTime></ValidityPeriod><Summary><![CDATA[<p>Trees at Farnham</p>]]></Summary><ClearedIncident>false</ClearedIncident></PtIncident></Incidents>`;

describe("Knowledgebase", () => {
	it("reads companies, disrupted routes and their incidents", () => {
		const companies = parseIndicators(INDICATORS);
		const incidents = parseIncidents(INCIDENTS);
		const sw = companies.get("SW")!;
		expect(companyState(sw.words)).toBe("minor-delays");
		expect(routeStatus(sw, "alton line", incidents, NOW)).toEqual({
			status: "minor-delays",
			detail: "Trees at Farnham",
		});
		// Not listed: never assumed good.
		expect(routeStatus(sw, "Portsmouth Line", incidents, NOW).status).toBe(
			"unknown",
		);
		expect(
			routeStatus(
				{ ...sw, words: "Good service" },
				"Alton Line",
				incidents,
				NOW,
			).status,
		).toBe("information");
		const cleared = new Map([["ABC", { summary: "x", cleared: true }]]);
		expect(routeStatus(sw, "Alton Line", cleared, NOW).status).toBe("unknown");
	});

	it("keeps words it does not know as unknown", () => {
		expect(companyState("Buses replace trains")).toBe("unknown");
	});

	it("refuses a DOCTYPE, text that is not XML, and a feed with no companies", () => {
		for (const bad of [
			`<!DOCTYPE x [<!ENTITY a "b">]>${INDICATORS}`,
			"nope",
			"<NSI/>",
		])
			expect(() => parseIndicators(bad)).toThrow();
	});
});

// ---- The whole plugin, against a fake fetch ------------------------------------------------------

let core: Core | undefined;
afterEach(() => core?.stop());

type Reply = {
	status?: number;
	body?: unknown;
	headers?: Record<string, string>;
};
function world(routes: (url: URL, headers: Headers) => Reply | undefined) {
	const requests: string[] = [];
	const timers: Array<{ fn: () => void; ms: number }> = [];
	const clock = { now: NOW };
	const fetchImpl = (async (input: string, init: RequestInit) => {
		const url = new URL(input);
		requests.push(url.href);
		const r = routes(url, new Headers(init.headers)) ?? { status: 500 };
		return new Response(
			typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}),
			{ status: r.status ?? 200, headers: r.headers },
		);
	}) as unknown as typeof fetch;
	const deps = {
		fetch: fetchImpl,
		now: () => clock.now,
		setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }),
		clearTimeout: () => {},
	};
	const settle = async () => {
		for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
	};
	return {
		requests,
		timers,
		clock,
		deps,
		async start(
			settings: Record<string, unknown>,
			credentials: Record<string, string> = {},
		) {
			core = createCore({
				logSink: (e) => logs.push(JSON.stringify(e)),
				pluginLauncher: inProcessLauncher({
					"uk-transit": () => createUkTransitPlugin(deps),
				}),
			});
			core.start();
			core.plugins.add({
				instanceId: "uk",
				pluginId: "uk-transit",
				entry: "x",
				settings,
				credentials,
				grants: [],
				dataDir: "",
			});
			await settle();
		},
		/** Run every timer once, at a later time. */
		async later(ms: number) {
			clock.now += ms;
			for (const t of timers.splice(0)) t.fn();
			await settle();
		},
	};
}
const logs: string[] = [];
const data = <T>(capability: string) =>
	(core!.state.get(`plugins.byInstance.uk.${capability}`) as { data: T }).data;
const lines = () => data<TransitStatus>("transit.status").lines;
const boards = () => data<TransitDepartures>("transit.departures").boards;
const instance = () =>
	core!.state.get("plugins.instances.uk") as {
		status: string;
		reason?: string;
	};
const RAIL = "https://api1.raildata.org.uk";
const tflLine = (id: string, severity = 10) => ({
	id,
	name: id.toUpperCase(),
	lineStatuses: [{ statusSeverity: severity }],
});
const tflStatus = (url: URL, severity?: number) => ({
	body: decodeURIComponent(url.pathname)
		.split("/")[2]!
		.split(",")
		.map((id) => tflLine(id, severity)),
});

describe("the plugin", () => {
	it("asks TfL once for the name of a station with no trains", async () => {
		const w = world((url) => ({
			body: url.pathname.endsWith("/Arrivals")
				? []
				: { commonName: "Canary Wharf DLR Station" },
		}));
		await w.start({ boards: [{ id: "d", station: "tfl:940GZZDLCAN" }] });
		expect(boards()[0]!.name).toBe("Canary Wharf");
		await w.later(30_000);
		expect(boards()[0]!.name).toBe("Canary Wharf");
		expect(w.requests).toHaveLength(3);
	});

	it("asks for nothing when nothing is set up", async () => {
		const w = world(() => undefined);
		await w.start({});
		expect(w.requests).toEqual([]);
		expect(instance().status).toBe("ok");
		expect(lines()).toEqual([]);
		expect(boards()).toEqual([]);
	});

	it("gives lines and companies from TfL, and a route its company's status, saying so", async () => {
		const w = world((url) =>
			tflStatus(url, url.pathname.includes("south") ? 9 : 10),
		);
		await w.start({ lines: ["jubilee", "nr:SW", "nr:SW/Alton Line"] });
		expect(lines().map((l) => [l.id, l.name, l.status, l.scope])).toEqual([
			["jubilee", "JUBILEE", "minor-delays", undefined],
			["nr:SW", "South Western Railway", "minor-delays", undefined],
			["nr:SW/Alton Line", "Alton Line", "minor-delays", "operator"],
		]);
		expect(w.requests).toHaveLength(1);
		expect(data<TransitStatus>("transit.status").attribution).toContain(
			"Powered by TfL Open Data",
		);
	});

	it("credits only the services it uses, and none once it is turned off", async () => {
		const credits = () =>
			(
				core!.state.get("plugins.byInstance.uk.transit.status") as
					{ data: { attribution?: string[] } } | undefined
			)?.data.attribution;
		await world(() => undefined).start({});
		expect(credits()).toBeUndefined();
		core!.stop();

		await world(() => ({ body: [] })).start({
			boards: [{ id: "t", name: "T", station: "tfl:940GZZLUWLO" }],
		});
		expect(credits()).toContain("Powered by TfL Open Data");
		expect(credits()!.join()).not.toContain("National Rail");
		await core!.plugins.remove("uk");
		expect(credits()).toBeUndefined();
		expect(core!.state.get("plugins.merged.transit.status")).toEqual({});
		core!.stop();

		// A National Rail board alone uses nothing of TfL's.
		await world(() => ({ body: { trainServices: [] } })).start(
			{
				boards: [{ id: "r", station: "nr:VXH" }],
				railBoardUrl: `${RAIL}/b`,
			},
			{ railKey: "K" },
		);
		expect(credits()).toEqual(["Powered by National Rail Enquiries"]);
	});

	it("finds the one line TfL does not know, and gives the rest", async () => {
		const w = world((url) =>
			url.pathname.includes("nonsense") ? { status: 404 } : tflStatus(url),
		);
		await w.start({ lines: ["jubilee", "nonsense", "dlr"] });
		expect(lines().map((l) => l.status)).toEqual(["good", "unknown", "good"]);
		expect(instance()).toMatchObject({
			status: "degraded",
			reason: expect.stringContaining("nonsense"),
		});
	});

	it("shares one request between boards of a station", async () => {
		const w = world(() => ({ body: [] }));
		await w.start({
			boards: [
				{ id: "a", name: "A", station: "tfl:940GZZLUWLO", platforms: ["5"] },
				{ id: "b", station: "tfl:940GZZLUWLO", platforms: ["6"] },
			],
		});
		expect(w.requests).toHaveLength(1);
		expect(boards().map((b) => b.id)).toEqual(["a", "b"]);
	});

	it("uses National Rail for companies and routes, and TfL when that has failed for 10 minutes", async () => {
		let down = false;
		const w = world((url, headers) => {
			if (url.hostname === "api.tfl.gov.uk") return tflStatus(url);
			if (down) return { status: 500 };
			if (headers.get("x-apikey") === "I") return { body: INDICATORS };
			return { body: INCIDENTS };
		});
		await w.start(
			{
				lines: ["nr:SW", "nr:SW/Alton Line", "nr:TL"],
				serviceIndicatorUrl: `${RAIL}/nsi`,
				incidentsUrl: `${RAIL}/inc`,
			},
			{ serviceIndicatorKey: "I", incidentsKey: "N" },
		);
		const states = () => lines().map((l) => [l.status, l.scope]);
		expect(states()).toEqual([
			["minor-delays", undefined],
			["minor-delays", undefined],
			["good", undefined],
		]);
		expect(lines()[1]!.detail).toBe("Trees at Farnham");
		down = true;
		await w.later(5 * 60_000);
		expect(states()[0]).toEqual(["minor-delays", undefined]);
		expect(instance().status).toBe("degraded");
		await w.later(6 * 60_000);
		expect(states()).toEqual([
			["good", undefined],
			["good", "operator"],
			["good", undefined],
		]);
	});

	it("keeps one source working while the other fails, and the failed one's trains with their age", async () => {
		let railDown = false;
		const w = world((url) => {
			if (url.hostname === "api.tfl.gov.uk")
				return {
					body: [
						{
							id: "1",
							lineId: "jubilee",
							destinationName: "Stanmore",
							expectedArrival: at(30),
							naptanId: "S",
						},
					],
				};
			return railDown
				? { status: 503 }
				: {
						body: {
							generatedAt: at(0),
							locationName: "Vauxhall",
							platformAvailable: true,
							trainServices: [
								{
									std: "05:30",
									etd: "On time",
									destination: [{ locationName: "Woking" }],
									serviceID: "1",
								},
							],
						},
					};
		});
		await w.start(
			{
				boards: [
					{ id: "tube", station: "tfl:940GZZLUWLO" },
					{ id: "train", station: "nr:VXH", callingAt: "CLJ" },
				],
				railBoardUrl: `${RAIL}/board`,
			},
			{ railKey: "K" },
		);
		expect(w.requests.find((r) => r.startsWith(`${RAIL}/`))).toMatch(
			/^https:\/\/api1\.raildata\.org\.uk\/board\/LDBWS\/api\/20220120\/GetDepartureBoard\/VXH\?.*filterCrs=CLJ/,
		);
		expect(
			boards().map((b) => [b.name, b.departures.length, b.problem]),
		).toEqual([
			["940GZZLUWLO", 1, undefined],
			["Vauxhall", 1, undefined],
		]);
		railDown = true;
		await w.later(60_000);
		expect(
			boards().map((b) => [b.departures.length, b.problem, b.updatedAt]),
		).toEqual([
			[1, undefined, at(1)],
			[1, "unavailable", at(0)],
		]);
		expect(instance()).toMatchObject({
			status: "degraded",
			reason: "National Rail cannot be reached",
		});
		// Trains go while it is offline.
		await w.later(40 * 60_000);
		expect(boards()[1]!.departures).toEqual([]);
	});

	it("shows a rail station's trains, which TfL gives without a line, by platform", async () => {
		// The shape of a real TfL answer for a rail station.
		const train = (min: number, name: string, platformName: string) => ({
			platformName,
			destinationNaptanId: name,
			destinationName: `${name} Rail Station`,
			naptanId: "910GSUTTON",
			stationName: "Sutton Rail Station",
			scheduledTimeOfDeparture: at(min),
			estimatedTimeOfDeparture: at(min),
			departureStatus: "OnTime",
		});
		const w = world(() => ({
			body: [
				train(31, "London Blackfriars", "Platform 1"),
				train(6, "Epsom", "Platform 2"),
				train(91, "London Blackfriars", "Platform Unknown"),
				train(1, "London Blackfriars", "Platform 1"),
			],
		}));
		await w.start({
			boards: [
				{
					id: "north",
					station: "tfl:910GSUTTON",
					lines: ["thameslink"],
					platforms: ["1"],
				},
			],
		});
		expect(w.requests[0]).toContain("ArrivalDepartures?lineIds=thameslink");
		expect(boards()[0]).toMatchObject({
			name: "Sutton",
			withoutPlatform: 1,
		});
		expect(
			boards()[0]!.departures.map((d) => [d.destination, d.scheduledAt]),
		).toEqual([
			["London Blackfriars", at(1)],
			["London Blackfriars", at(31)],
		]);
	});

	it("says National Rail boards need a key, and leaves TfL working", async () => {
		const w = world(() => ({ body: [] }));
		await w.start({
			boards: [
				{ id: "t", station: "tfl:940GZZLUWLO" },
				{ id: "r", station: "nr:VXH" },
			],
		});
		expect(boards()[1]!.problem).toBe("not-authorised");
		expect(instance().status).toBe("degraded");
		expect(
			w.requests.every((r) => r.startsWith("https://api.tfl.gov.uk/")),
		).toBe(true);
	});

	it("takes TfL's 429 for a wrong key as that, does not retry it, and logs no key or URL", async () => {
		const w = world(() => ({
			status: 429,
			body: "Invalid app_key is provided.",
		}));
		logs.length = 0;
		await w.start({ lines: ["jubilee"] }, { tflKey: "SECRET1" });
		expect(instance()).toMatchObject({
			status: "down",
			reason: "TfL refused the key",
		});
		expect(w.timers).toEqual([]);
		// The failure is logged, so there is something here that could have leaked.
		expect(logs.join()).toContain("TfL request failed");
		expect(logs.join()).not.toContain("SECRET1");
		expect(logs.join()).not.toContain("api.tfl.gov.uk");
	});

	it("refuses a feed over its size limit, and falls back to TfL", async () => {
		const w = world((url) =>
			url.hostname === "api.tfl.gov.uk"
				? tflStatus(url)
				: {
						body: INDICATORS.replace(
							"Read about this",
							"x".repeat(8 * 1024 * 1024),
						),
					},
		);
		await w.start(
			{ lines: ["nr:SW"], serviceIndicatorUrl: `${RAIL}/nsi` },
			{ serviceIndicatorKey: "I" },
		);
		// The feed says minor delays; TfL says good service.
		expect(lines()[0]!.status).toBe("good");
		expect(instance().status).toBe("degraded");
	});

	it("waits as long as a rate limit asks", async () => {
		const w = world(() => ({
			status: 429,
			body: "slow down",
			headers: { "retry-after": "900" },
		}));
		await w.start({ lines: ["jubilee"] });
		expect(w.timers.map((t) => t.ms)).toEqual([900_000]);
	});

	it("says what is wrong with settings it cannot use", async () => {
		const w = world(() => undefined);
		await w.start({ boards: [{ id: "a", station: "Waterloo" }] });
		expect(instance()).toMatchObject({
			status: "down",
			reason: expect.stringContaining("Board a"),
		});
	});
});

describe("Test connection", () => {
	const probe = (
		routes: Parameters<typeof world>[0],
		settings: object,
		credentials: Record<string, string>,
	) =>
		createUkTransitPlugin(world(routes).deps).probe!({
			settings: settings as Record<string, unknown>,
			credentials,
		});

	it("passes when each service in use answers", async () => {
		expect(await probe(() => ({ body: [] }), {}, {})).toEqual({
			ok: true,
			connections: [{ id: "tfl", ok: true }],
		});
	});

	it("reports each connection, testing the rest when one fails", async () => {
		const r = await probe(
			(u) =>
				u.pathname.startsWith("/si")
					? { status: 403 }
					: u.hostname.startsWith("api1")
						? { body: "<x/>" }
						: { body: [] },
			{
				serviceIndicatorUrl: `${RAIL}/si`,
				incidentsUrl: `${RAIL}/inc`,
			},
			{ serviceIndicatorKey: "a", incidentsKey: "b", railKey: "c" },
		);
		expect(r.ok).toBe(false);
		expect(r.connections).toEqual([
			{
				id: "rail-board",
				ok: false,
				code: "invalid",
				message: "Live Departure Board: its key needs settings.railBoardUrl",
			},
			{
				id: "service-indicator",
				ok: false,
				code: "auth",
				message: expect.stringContaining("National Service Indicator"),
			},
			{ id: "incidents", ok: true },
			{ id: "tfl", ok: true },
		]);
	});

	it("checks the Stations feed is served without reading it", async () => {
		expect(
			await probe(
				(u) =>
					u.pathname === "/stations.xml" ? { status: 403 } : { body: [] },
				{ stationsUrl: `${RAIL}/stations.xml` },
				{ stationsKey: "x" },
			),
		).toMatchObject({
			ok: false,
			connections: [
				{ id: "stations", ok: false, code: "auth" },
				{ id: "tfl", ok: true },
			],
		});
	});

	it("names the service, and tells a wrong key from a rate limit", async () => {
		expect(
			await probe(
				() => ({ status: 429, body: "Invalid app_key is provided." }),
				{},
				{ tflKey: "x" },
			),
		).toMatchObject({
			code: "auth",
			message: expect.stringContaining("TfL"),
		});
		expect(
			await probe(() => ({ status: 429, body: "x" }), {}, {}),
		).toMatchObject({ code: "error" });
		expect(
			await probe(
				(u) => (u.hostname.startsWith("api1") ? { status: 401 } : { body: [] }),
				{ railBoardUrl: `${RAIL}/b` },
				{ railKey: "x" },
			),
		).toMatchObject({
			code: "auth",
			message: expect.stringContaining("Live Departure Board"),
		});
		expect(
			await probe(() => ({ body: [] }), {}, { railKey: "x" }),
		).toMatchObject({
			code: "invalid",
			message: expect.stringContaining("railBoardUrl"),
		});
	});
});
