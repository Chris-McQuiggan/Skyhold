/**
 * Choices for the admin remote's settings form (ADR-031;
 * docs/plugins/uk-transit.md#settings-form). Each kind answers from the services with the
 * instance's saved keys and URLs; a source that cannot answer is left out with a notice, so the
 * others still help. Ids are exactly what the settings take.
 */
import type { LookupItem, LookupParams, LookupResult } from "@skyhold/sdk";
import { COMPANIES } from "./companies";
import type { RawDeparture } from "./departures";
import { RequestError } from "./http";
import { feed, parseIndicators } from "./knowledgebase";
import { railApi } from "./rail";
import { parseSettings, type UkTransitSettings } from "./settings";
import { matchStations, railStations } from "./stations";
import { tflApi } from "./tfl";

const MODE_NAMES: Record<string, string> = {
	tube: "Tube",
	dlr: "DLR",
	overground: "Overground",
	"elizabeth-line": "Elizabeth line",
	tram: "Tram",
};

const why = (error: unknown) => {
	const kind = error instanceof RequestError ? error.kind : "unavailable";
	return {
		auth: "refused the key",
		"rate-limit": "is limiting requests; try again later",
		"not-found": "did not recognise the request",
		unavailable: "could not be reached",
	}[kind];
};

/** Platforms in the order people read them: 1, 2, 2a, 10, then letters. */
const byPlatform = (a: string, b: string) =>
	a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

export async function lookup(
	params: LookupParams,
	deps: { fetch: typeof fetch; now: () => number },
): Promise<LookupResult> {
	let s: UkTransitSettings;
	try {
		s = parseSettings(params.settings);
	} catch (error) {
		return { ok: false, code: "invalid", message: (error as Error).message };
	}
	const { tflKey, railKey, serviceIndicatorKey, stationsKey } =
		params.credentials;
	const tfl = tflApi(tflKey, deps.fetch);
	const query = (params.query ?? "").trim();
	const items: LookupItem[] = [];
	const notices: string[] = [];
	const done = (): LookupResult => ({
		ok: true,
		items,
		...(notices.length ? { notice: notices.join(" ") } : {}),
	});
	const attempt = async (source: string, run: () => Promise<void>) => {
		try {
			await run();
		} catch (error) {
			notices.push(`${source} ${why(error)}.`);
		}
	};
	// National Rail stations are offered only where an `nr:` board could show them: with the
	// Stations connection to find them and the Live Departure Board to show them. The form
	// says which connections are missing, so no notice here.
	const nrStations = async () => {
		if (!stationsKey || !s.stationsUrl || !railKey || !s.railBoardUrl) return;
		const url = s.stationsUrl;
		await attempt("The National Rail station list", async () => {
			const all = await railStations(url, stationsKey, params.dataDir, deps);
			for (const st of matchStations(all, query))
				items.push({
					id: `nr:${st.crs}`,
					name: st.name,
					detail: `National Rail · ${st.crs}`,
				});
		});
	};
	const needQuery = (): LookupResult => ({
		ok: false,
		code: "invalid",
		message: "Type at least two letters",
	});

	switch (params.kind) {
		// A board's station: TfL's and National Rail's, each with its prefix, or TfL's only.
		case "stations":
		case "tfl-stations": {
			if (query.length < 2) return needQuery();
			await attempt("TfL", async () => {
				for (const st of await tfl.search(query))
					items.push({
						id: `tfl:${st.id}`,
						name: st.name,
						detail: `TfL · ${st.modes.map((m) => MODE_NAMES[m] ?? m).join(", ")}`,
					});
			});
			if (params.kind === "stations") await nrStations();
			return done();
		}
		// A National Rail board's "calling at": National Rail stations only.
		case "rail-stations": {
			if (query.length < 2) return needQuery();
			await nrStations();
			return done();
		}
		// Lines for line status: TfL's, every train company, and the routes National Rail names now.
		case "lines": {
			await attempt("TfL", async () => {
				for (const l of await tfl.lines())
					items.push({ id: l.id, name: l.name, detail: "TfL" });
			});
			for (const [code, c] of Object.entries(COMPANIES))
				items.push({
					id: `nr:${code}`,
					name: c.name,
					detail: "National Rail · whole company",
				});
			if (serviceIndicatorKey && s.serviceIndicatorUrl) {
				const url = s.serviceIndicatorUrl;
				await attempt("The National Service Indicator", async () => {
					const companies = parseIndicators(
						await feed(url, serviceIndicatorKey, deps.fetch),
					);
					for (const [code, c] of companies)
						for (const g of c.groups)
							items.push({
								id: `nr:${code}/${g.name}`,
								name: g.name,
								detail: `National Rail · route of ${COMPANIES[code]?.name ?? c.name}`,
							});
				});
				notices.push(
					"National Rail names a route only while it is disrupted, so other routes are not listed yet.",
				);
			}
			return done();
		}
		// The platforms a station's departures use now, from its live board.
		case "platforms": {
			const [source, station] = [
				query.slice(0, query.indexOf(":")),
				query.slice(query.indexOf(":") + 1),
			];
			if (!station || (source !== "tfl" && source !== "nr"))
				return {
					ok: false,
					code: "invalid",
					message: "Choose a station first",
				};
			if (source === "nr" && (!railKey || !s.railBoardUrl))
				return {
					ok: false,
					code: "invalid",
					message:
						"Platforms need the Live Departure Board key and URL on the Credentials page",
				};
			const seen = new Map<string, Set<string>>();
			const note = (r: { departures: RawDeparture[] }) => {
				for (const d of r.departures) {
					if (!d.platform) continue;
					const directions = seen.get(d.platform) ?? new Set<string>();
					const direction = d.platformText?.split(" - ")[0]?.trim();
					if (direction && direction !== d.platformText)
						directions.add(direction);
					seen.set(d.platform, directions);
				}
			};
			await attempt(source === "nr" ? "National Rail" : "TfL", async () => {
				if (source === "nr")
					return note(
						await railApi(s.railBoardUrl!, railKey!, deps.fetch).departures(
							station.toUpperCase(),
							undefined,
							deps.now,
						),
					);
				if (!station.startsWith("910G"))
					return note(await tfl.departures(station, []));
				// A rail station (910G…) answers only for named lines, and refuses a request naming
				// a line it does not time. Each is asked alone.
				for (const l of await tfl.stopLines(station))
					try {
						note(await tfl.departures(station, [l.id]));
					} catch (error) {
						if (!(error instanceof RequestError) || error.kind !== "not-found")
							throw error;
					}
			});
			for (const p of [...seen.keys()].sort(byPlatform))
				items.push({
					id: p,
					name: `Platform ${p}`,
					...(seen.get(p)!.size
						? { detail: [...seen.get(p)!].join(", ") }
						: {}),
				});
			notices.push(
				"Only platforms with departures in the next two hours are listed; others can be typed.",
			);
			return done();
		}
		// The TfL lines calling at a station, for a board's "lines".
		case "station-lines": {
			if (!query.startsWith("tfl:"))
				return {
					ok: false,
					code: "invalid",
					message: "Choose a TfL station first",
				};
			await attempt("TfL", async () => {
				for (const l of await tfl.stopLines(query.slice(4)))
					items.push({ id: l.id, name: l.name });
			});
			return done();
		}
		default:
			return {
				ok: false,
				code: "invalid",
				message: `No choices of kind ${params.kind}`,
			};
	}
}
