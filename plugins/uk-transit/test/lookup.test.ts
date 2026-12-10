import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LookupResult } from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { lookup } from "../src/lookup";
import {
	matchStations,
	parseStationList,
	parseStations,
} from "../src/stations";
import { parseSettings } from "../src/settings";

const RAIL = "https://api1.raildata.org.uk";
const STATIONS = `<?xml version="1.0"?><StationList xmlns="http://nationalrail.co.uk/xml/station"><Station><ChangeHistory><Name>ignored</Name></ChangeHistory><Name>East Croydon</Name><CrsCode>ECR</CrsCode></Station><Station><Name>West Croydon</Name><CrsCode>WCY</CrsCode></Station><Station><Name>Sutton</Name><CrsCode>SUO</CrsCode></Station><Station><Name>Sutton Common</Name><CrsCode>SUC</CrsCode></Station><Station><Name>West Sutton</Name><CrsCode>WSU</CrsCode></Station><Station><Name>No code</Name></Station></StationList>`;
const INDICATORS = `<?xml version="1.0"?><NSI><TOC><TocCode>TL</TocCode><TocName>Thameslink</TocName><Status>Minor delays on some routes</Status><ServiceGroup><GroupName>Sutton Loop</GroupName></ServiceGroup></TOC></NSI>`;

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

type Reply = { status?: number; body?: unknown };
function fake(routes: (url: URL) => Reply | undefined) {
	const requests: string[] = [];
	const fetchImpl = (async (input: string) => {
		const url = new URL(input);
		requests.push(url.href);
		const r = routes(url) ?? { status: 500 };
		return new Response(
			typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}),
			{ status: r.status ?? 200 },
		);
	}) as unknown as typeof fetch;
	return { requests, deps: { fetch: fetchImpl, now: () => 1_000_000 } };
}
const run = (
	routes: (url: URL) => Reply | undefined,
	kind: string,
	query: string | undefined,
	settings: Record<string, unknown> = {},
	credentials: Record<string, string> = {},
) => {
	dir ||= mkdtempSync(join(tmpdir(), "sky-lookup-"));
	const f = fake(routes);
	return {
		f,
		result: lookup(
			{
				kind,
				...(query !== undefined ? { query } : {}),
				settings,
				credentials,
				dataDir: dir,
			},
			f.deps,
		),
	};
};
const ok = async (r: Promise<LookupResult>) => {
	const x = await r;
	if (!x.ok) throw new Error(x.message);
	return x;
};

describe("the Knowledgebase station list", () => {
	it("keeps each station's own name and CRS code", () => {
		expect(parseStations(STATIONS)).toEqual([
			{ crs: "ECR", name: "East Croydon" },
			{ crs: "WCY", name: "West Croydon" },
			{ crs: "SUO", name: "Sutton" },
			{ crs: "SUC", name: "Sutton Common" },
			{ crs: "WSU", name: "West Sutton" },
		]);
		expect(() => parseStations("<!DOCTYPE x><x/>")).toThrow();
	});

	it("reads the JSON product too, wherever its stations are, and tells the forms apart", () => {
		const json = JSON.stringify({
			stations: [
				{
					crsCode: "SUO",
					name: "Sutton",
					operator: { code: "SN", name: "Southern" },
				},
				{ CRS: "SUC", stationName: "Sutton Common" },
				{ crs: "bad", name: "Not a code" },
			],
		});
		expect(parseStationList(json)).toEqual([
			{ crs: "SUO", name: "Sutton" },
			{ crs: "SUC", name: "Sutton Common" },
		]);
		expect(parseStationList(STATIONS).map((s) => s.crs)).toEqual([
			"ECR",
			"WCY",
			"SUO",
			"SUC",
			"WSU",
		]);
		expect(() => parseStationList("{ nope")).toThrow();
	});

	it("takes any of the JSON product's URLs as the one with every station", () => {
		const base = `${RAIL}/1010-nationalrail-knowledgebase-stations-feed-_json_---production5_0`;
		for (const path of ["stations", "stations/{crs}", "stations/tocs/{toc}"])
			expect(
				parseSettings({ stationsUrl: `${base}/${path}` }).stationsUrl,
			).toBe(`${base}/stations`);
	});

	it("ranks a code first, then names that start with what was typed", () => {
		const all = parseStations(STATIONS);
		expect(matchStations(all, "suc").map((s) => s.crs)).toEqual(["SUC"]);
		expect(matchStations(all, "sutt").map((s) => s.crs)).toEqual([
			"SUO",
			"SUC",
			"WSU",
		]);
	});
});

describe("settings choices (ADR-031)", () => {
	const stationSettings = {
		stationsUrl: `${RAIL}/stations.xml`,
		railBoardUrl: `${RAIL}/ldb`,
	};
	const stationKeys = { stationsKey: "stations-secret", railKey: "board" };

	it("finds TfL stations inside an interchange, and National Rail stations from a cached list", async () => {
		const routes = (u: URL): Reply | undefined => {
			if (u.pathname.startsWith("/StopPoint/Search/"))
				return {
					body: {
						matches: [
							{ id: "HUBECR", name: "East Croydon", modes: ["tram", "bus"] },
							{
								id: "940GZZCRWCR",
								name: "West Croydon Tram Stop",
								modes: ["tram"],
							},
						],
					},
				};
			if (u.pathname === "/StopPoint/HUBECR")
				return {
					body: {
						children: [
							{
								id: "490G1",
								modes: ["bus"],
								stopType: "NaptanBusCoachStation",
								commonName: "Bus",
							},
							{
								id: "940GZZCRECR",
								modes: ["tram"],
								stopType: "NaptanMetroStation",
								commonName: "East Croydon Tram Stop",
							},
						],
					},
				};
			if (u.pathname === "/stations.xml") return { body: STATIONS };
			return undefined;
		};
		const first = run(routes, "stations", "croy", stationSettings, stationKeys);
		const r = await ok(first.result);
		expect(r.items).toEqual([
			{ id: "tfl:940GZZCRECR", name: "East Croydon", detail: "TfL · Tram" },
			{ id: "tfl:940GZZCRWCR", name: "West Croydon", detail: "TfL · Tram" },
			{ id: "nr:ECR", name: "East Croydon", detail: "National Rail · ECR" },
			{ id: "nr:WCY", name: "West Croydon", detail: "National Rail · WCY" },
		]);
		expect(r.notice).toBeUndefined();
		// The second search answers from the cache, without the feed.
		const again = run(
			routes,
			"rail-stations",
			"common",
			stationSettings,
			stationKeys,
		);
		expect((await ok(again.result)).items.map((i) => i.id)).toEqual(["nr:SUC"]);
		expect(again.f.requests).toEqual([]);
		expect(readFileSync(join(dir, "rail-stations.json"), "utf8")).not.toContain(
			"stations-secret",
		);
	});

	it("offers National Rail stations only where an nr: board can run, and TfL's alone on request", async () => {
		const routes = (u: URL): Reply | undefined =>
			u.pathname.startsWith("/StopPoint/Search/")
				? {
						body: {
							matches: [
								{ id: "940GZZLUWIM", name: "Wimbledon", modes: ["tube"] },
							],
						},
					}
				: u.pathname === "/stations.xml"
					? { body: STATIONS }
					: undefined;
		// The Stations key without the Live Departure Board: no National Rail stations, no note.
		const noBoard = run(
			routes,
			"stations",
			"wim",
			{ stationsUrl: `${RAIL}/stations.xml` },
			{ stationsKey: "s" },
		);
		const r = await ok(noBoard.result);
		expect(r.items.map((i) => i.id)).toEqual(["tfl:940GZZLUWIM"]);
		expect(r.notice).toBeUndefined();
		expect(noBoard.f.requests.some((x) => x.includes("stations.xml"))).toBe(
			false,
		);
		// TfL's only, even with every key.
		const tflOnly = run(
			routes,
			"tfl-stations",
			"wim",
			stationSettings,
			stationKeys,
		);
		expect((await ok(tflOnly.result)).items.map((i) => i.id)).toEqual([
			"tfl:940GZZLUWIM",
		]);
		expect(tflOnly.f.requests.some((x) => x.includes("stations.xml"))).toBe(
			false,
		);
	});

	it("says when a source fails, and keeps the others", async () => {
		const r = await ok(
			run(
				(u) =>
					u.pathname.startsWith("/StopPoint/Search/")
						? { status: 503 }
						: undefined,
				"stations",
				"croy",
			).result,
		);
		expect(r.items).toEqual([]);
		expect(r.notice).toBe("TfL could not be reached.");
		expect(await run(() => undefined, "stations", "b").result).toMatchObject({
			ok: false,
			code: "invalid",
		});
	});

	it("lists TfL lines, every train company, and the routes National Rail names now", async () => {
		const r = await ok(
			run(
				(u) =>
					u.pathname.startsWith("/Line/Mode/")
						? { body: [{ id: "jubilee", name: "Jubilee" }] }
						: u.pathname === "/nsi.xml"
							? { body: INDICATORS }
							: undefined,
				"lines",
				undefined,
				{ serviceIndicatorUrl: `${RAIL}/nsi.xml` },
				{ serviceIndicatorKey: "k" },
			).result,
		);
		expect(r.items[0]).toEqual({
			id: "jubilee",
			name: "Jubilee",
			detail: "TfL",
		});
		expect(r.items).toContainEqual({
			id: "nr:TL",
			name: "Thameslink",
			detail: "National Rail · whole company",
		});
		expect(r.items.at(-1)).toEqual({
			id: "nr:TL/Sutton Loop",
			name: "Sutton Loop",
			detail: "National Rail · route of Thameslink",
		});
		expect(r.notice).toContain("only while it is disrupted");
	});

	it("offers the platforms a station uses now, in order, with TfL's directions", async () => {
		const tfl = await ok(
			run(
				(u) =>
					u.pathname === "/StopPoint/940GZZLUWLO/Arrivals"
						? {
								body: [
									{
										id: "1",
										expectedArrival: "2026-12-02T10:00:00Z",
										destinationName: "Stanmore",
										platformName: "Westbound - Platform 10",
									},
									{
										id: "2",
										expectedArrival: "2026-12-02T10:01:00Z",
										destinationName: "Stratford",
										platformName: "Eastbound - Platform 2",
									},
								],
							}
						: undefined,
				"platforms",
				"tfl:940GZZLUWLO",
			).result,
		);
		expect(tfl.items).toEqual([
			{ id: "2", name: "Platform 2", detail: "Eastbound" },
			{ id: "10", name: "Platform 10", detail: "Westbound" },
		]);
		expect(
			await run(() => undefined, "platforms", "nr:SUO").result,
		).toMatchObject({
			ok: false,
			message: expect.stringContaining("Live Departure Board"),
		});
		const nr = run(
			(u) =>
				u.pathname.includes("/GetDepartureBoard/SUO")
					? {
							body: {
								locationName: "Sutton",
								trainServices: [
									{
										std: "10:12",
										etd: "On time",
										platform: "1",
										destination: [{ locationName: "Luton" }],
										serviceID: "a",
									},
									{
										std: "10:20",
										etd: "On time",
										platform: "2",
										destination: [{ locationName: "Epsom" }],
										serviceID: "b",
									},
								],
							},
						}
					: undefined,
			"platforms",
			"nr:SUO",
			{ railBoardUrl: `${RAIL}/ldb` },
			{ railKey: "k" },
		);
		expect((await ok(nr.result)).items.map((i) => i.id)).toEqual(["1", "2"]);
	});

	it("asks a TfL rail station for each line calling there, skipping lines it refuses", async () => {
		const r = run(
			(u) =>
				u.pathname === "/StopPoint/910GSUTTON"
					? {
							body: {
								lines: [
									{ id: "southern", name: "Southern" },
									{ id: "thameslink", name: "Thameslink" },
								],
								lineModeGroups: [
									{
										modeName: "national-rail",
										lineIdentifier: ["southern", "thameslink"],
									},
								],
							},
						}
					: u.pathname === "/StopPoint/910GSUTTON/ArrivalDepartures" &&
						  u.searchParams.get("lineIds") === "thameslink"
						? {
								body: [
									{
										id: "a",
										scheduledTimeOfDeparture: "2026-12-02T10:00:00Z",
										destinationName: "Luton Rail Station",
										platformName: "1",
									},
								],
							}
						: u.pathname.endsWith("/ArrivalDepartures")
							? { status: 400 }
							: undefined,
			"platforms",
			"tfl:910GSUTTON",
		);
		// Southern is refused, and Thameslink still answers.
		expect(await r.result).toMatchObject({
			ok: true,
			items: [{ id: "1", name: "Platform 1" }],
		});
		expect(r.f.requests.filter((x) => x.includes("lineIds="))).toHaveLength(2);
	});

	it("lists the TfL lines at a station, buses left out", async () => {
		const r = await ok(
			run(
				(u) =>
					u.pathname === "/StopPoint/910GSTFD"
						? {
								body: {
									lines: [
										{ id: "elizabeth", name: "Elizabeth line" },
										{ id: "25", name: "25" },
									],
									lineModeGroups: [
										{
											modeName: "elizabeth-line",
											lineIdentifier: ["elizabeth"],
										},
										{ modeName: "bus", lineIdentifier: ["25"] },
									],
								},
							}
						: undefined,
				"station-lines",
				"tfl:910GSTFD",
			).result,
		);
		expect(r.items).toEqual([{ id: "elizabeth", name: "Elizabeth line" }]);
	});

	it("refuses an unknown kind", async () => {
		expect(await run(() => undefined, "nope", undefined).result).toMatchObject({
			ok: false,
			code: "invalid",
		});
	});
});
