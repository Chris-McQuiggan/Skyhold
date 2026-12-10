/**
 * National Rail's Live Departure Board (docs/plugins/uk-transit.md#national-rail), from its
 * OpenAPI document. Not yet checked against the live service, which needs a key.
 */
import type { Departure } from "@skyhold/sdk";
import type { RawDeparture, StationDepartures } from "./departures";
import { RequestError, getJson } from "./http";

const ZONE = "Europe/London";
/** A platform filter needs more rows than are shown. */
const ROWS = 50;

export const RAIL_ATTRIBUTION = "Powered by National Rail Enquiries";

interface Place {
	locationName?: string;
	via?: string | null;
}
interface Service {
	std?: string;
	etd?: string;
	platform?: string | null;
	destination?: Place[] | null;
	currentDestinations?: Place[] | null;
	operator?: string;
	isCancelled?: boolean;
	cancelReason?: string | null;
	delayReason?: string | null;
	serviceID?: string;
}
export interface StationBoard {
	generatedAt?: string;
	locationName?: string;
	platformAvailable?: boolean;
	trainServices?: Service[] | null;
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)/;

/**
 * The instant a local "HH:mm" means: the one nearest to `near`, over midnight and in both
 * readings of the hour that repeats when the clocks go back.
 */
export function clockNear(
	text: string | undefined,
	near: number,
): number | null {
	const m = CLOCK.exec(text?.trim() ?? "");
	if (!m) return null;
	const day = Temporal.Instant.fromEpochMilliseconds(near)
		.toZonedDateTimeISO(ZONE)
		.toPlainDate();
	const time = new Temporal.PlainTime(Number(m[1]), Number(m[2]));
	let best: number | null = null;
	for (const days of [-1, 0, 1])
		for (const disambiguation of ["earlier", "later"] as const) {
			const at = day
				.add({ days })
				.toPlainDateTime(time)
				.toZonedDateTime(ZONE, { disambiguation }).epochMilliseconds;
			if (best === null || Math.abs(at - near) < Math.abs(best - near))
				best = at;
		}
	return best;
}

function times(
	s: Service,
	scheduled: number,
): Pick<Departure, "state" | "expectedAt"> {
	const etd = s.etd?.trim() ?? "";
	if (s.isCancelled || /^cancelled$/i.test(etd)) return { state: "cancelled" };
	if (/^on time$/i.test(etd))
		return { state: "on-time", expectedAt: new Date(scheduled).toISOString() };
	if (/^delayed$/i.test(etd)) return { state: "delayed" };
	const expected = clockNear(etd, scheduled);
	// Words not understood give no expected time.
	if (expected === null) return { state: "scheduled" };
	return {
		state: expected === scheduled ? "on-time" : "expected",
		expectedAt: new Date(expected).toISOString(),
	};
}

export function fromBoard(b: StationBoard, now: number): StationDepartures {
	const generated = Date.parse(b.generatedAt ?? "");
	const near = Number.isNaN(generated) ? now : generated;
	const departures: RawDeparture[] = [];
	for (const s of b.trainServices ?? []) {
		const scheduled = clockNear(s.std, near);
		// No departure time: it ends here.
		if (scheduled === null) continue;
		const places = s.currentDestinations?.length
			? s.currentDestinations
			: (s.destination ?? []);
		const destination = places
			.map((p) => p.locationName)
			.filter(Boolean)
			.join(" & ");
		if (!destination) continue;
		const when = times(s, scheduled);
		const via = places.find((p) => p.via)?.via;
		const reason = when.state === "cancelled" ? s.cancelReason : s.delayReason;
		const platform = s.platform?.trim();
		departures.push({
			id: s.serviceID ?? `${s.std}/${destination}`,
			destination,
			...(via ? { via } : {}),
			...(s.operator ? { line: s.operator } : {}),
			...(platform ? { platform } : {}),
			scheduledAt: new Date(scheduled).toISOString(),
			...when,
			...(reason ? { reason } : {}),
		});
	}
	return {
		...(b.locationName ? { name: b.locationName } : {}),
		departures,
		platforms: b.platformAvailable !== false,
	};
}

export function railApi(base: string, key: string, fetchImpl: typeof fetch) {
	const get = async (crs: string, query: Record<string, string>) => {
		const url = new URL(
			`${base}/LDBWS/api/20220120/GetDepartureBoard/${encodeURIComponent(crs)}`,
		);
		for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
		const r = await getJson(
			url.href,
			{ "x-apikey": key },
			{ fetch: fetchImpl },
		);
		if (!r || typeof r !== "object") throw new RequestError("unavailable");
		return r as StationBoard;
	};
	return {
		async departures(
			crs: string,
			callingAt: string | undefined,
			now: () => number,
		): Promise<StationDepartures> {
			const b = await get(crs, {
				numRows: String(ROWS),
				timeWindow: "120",
				...(callingAt ? { filterCrs: callingAt, filterType: "to" } : {}),
			});
			return fromBoard(b, now());
		},
		async check(): Promise<void> {
			await get("PAD", { numRows: "1" });
		},
	};
}
