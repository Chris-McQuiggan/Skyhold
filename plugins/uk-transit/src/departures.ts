/** A source's departures, and the board a household set up from them. */
import {
	MAX_BOARD_DEPARTURES,
	type Departure,
	type DepartureBoard,
} from "@skyhold/sdk";
import type { BoardSetting } from "./settings";

export interface RawDeparture extends Departure {
	lineId?: string;
	/** The platform's own words, for matching a direction ("Westbound - Platform 5"). */
	platformText?: string;
}

export interface StationDepartures {
	name?: string;
	departures: RawDeparture[];
	/** False when the station publishes no platforms. */
	platforms: boolean;
}

/** When it goes: expected where known, else timetabled. */
export const departsAt = (d: Departure): number =>
	Date.parse(
		(d.state === "cancelled" ? d.scheduledAt : d.expectedAt) ??
			d.scheduledAt ??
			d.expectedAt!,
	);

/** A delayed train with no known time may go long after it should have: kept this long. */
const DELAYED_MS = 60 * 60_000;
const same = (a: string) => a.replace(/\s+/g, "").toLowerCase();

export function board(
	setting: BoardSetting,
	raw: StationDepartures | undefined,
	now: number,
	extra: Pick<DepartureBoard, "problem" | "updatedAt">,
): DepartureBoard {
	const wanted = new Set(setting.platforms.map(same));
	const soonest = now + setting.walkMinutes * 60_000;
	let withoutPlatform = 0;
	const shown: Departure[] = [];
	for (const d of raw?.departures ?? []) {
		const at = departsAt(d);
		const gone = d.state === "delayed" ? at + DELAYED_MS < now : at < soonest;
		if (gone) continue;
		// `ArrivalDepartures` names no line: TfL already limited it to the ones asked for.
		if (d.lineId && setting.lines.length && !setting.lines.includes(d.lineId))
			continue;
		if (
			setting.direction &&
			!d.platformText?.toLowerCase().startsWith(setting.direction.toLowerCase())
		)
			continue;
		if (wanted.size) {
			if (d.platform === undefined) {
				if (setting.unknownPlatform === "hide") {
					withoutPlatform++;
					continue;
				}
			} else if (!wanted.has(same(d.platform))) continue;
		}
		const { lineId: _l, platformText: _p, ...departure } = d;
		shown.push(departure);
	}
	shown.sort((a, b) => departsAt(a) - departsAt(b));
	const problem =
		extra.problem ??
		(wanted.size && raw && !raw.platforms ? "no-platforms" : undefined);
	return {
		id: setting.id,
		name: setting.name ?? raw?.name ?? setting.station,
		...(setting.platforms.length ? { platforms: setting.platforms } : {}),
		departures: shown.slice(0, MAX_BOARD_DEPARTURES),
		...(withoutPlatform ? { withoutPlatform } : {}),
		...(problem ? { problem } : {}),
		...(extra.updatedAt ? { updatedAt: extra.updatedAt } : {}),
	};
}
