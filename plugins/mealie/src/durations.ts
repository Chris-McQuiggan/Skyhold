/**
 * Step durations from step text (docs/plugins/mealie.md D2, "Timer suggestions"). The en-GB
 * pattern set: a number or a range followed by a unit word ("10 minutes", "10–12 mins",
 * "1½ hours", "an hour", "half an hour", "1 hour 30 minutes"). Every duration in the text is
 * offered, in order, each once; one over 24 hours is not. A range offers its lower bound and keeps
 * the range for the label.
 */

export interface FoundDuration {
	seconds: number;
	/** The upper bound of a range, in seconds. */
	upToSeconds?: number;
}

const WORDS: Record<string, number> = {
	a: 1,
	an: 1,
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	eleven: 11,
	twelve: 12,
	fifteen: 15,
	twenty: 20,
	thirty: 30,
	forty: 40,
	"forty-five": 45,
	fifty: 50,
	sixty: 60,
};
const FRACTIONS: Record<string, number> = {
	"½": 0.5,
	"¼": 0.25,
	"¾": 0.75,
	"⅓": 1 / 3,
};

const NUM =
	"(?:\\d+(?:[.,]\\d+)?(?:\\s*[½¼¾⅓])?|\\d+\\s+\\d\\/\\d|\\d\\/\\d|[½¼¾⅓]|forty-five|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty)";
const UNIT = "(hours?|hrs?|h|minutes?|mins?|seconds?|secs?)";
const RANGE = "(?:\\s*(?:-|–|—|to|or)\\s*)";
const PATTERN = new RegExp(
	`(?<![\\w.,/])(${NUM})(?:${RANGE}(${NUM}))?\\s*${UNIT}(?![\\w])`,
	"gi",
);
const HALF_HOUR = /\bhalf an hour\b/gi;
const HOUR_AND_HALF = /\b(?:an|one) hour and a half\b/gi;

function value(raw: string): number | null {
	const s = raw.trim().toLowerCase();
	if (s in WORDS) return WORDS[s]!;
	if (s in FRACTIONS) return FRACTIONS[s]!;
	const mixed = /^(\d+)\s+(\d)\/(\d)$/.exec(s);
	if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
	const frac = /^(\d)\/(\d)$/.exec(s);
	if (frac) return Number(frac[1]) / Number(frac[2]);
	const withGlyph = /^(\d+(?:[.,]\d+)?)\s*([½¼¾⅓])$/.exec(s);
	if (withGlyph)
		return Number(withGlyph[1]!.replace(",", ".")) + FRACTIONS[withGlyph[2]!]!;
	const n = Number(s.replace(",", "."));
	return Number.isFinite(n) ? n : null;
}

function unitSeconds(unit: string): number {
	const u = unit.toLowerCase();
	if (u.startsWith("h")) return 3600;
	if (u.startsWith("m")) return 60;
	return 1;
}

interface Match {
	start: number;
	end: number;
	seconds: number;
	upTo?: number;
	unit: number;
}

/** Every duration in the text, adjacent hour-and-minute parts merged. */
export function findDurations(text: string): FoundDuration[] {
	const matches: Match[] = [];
	const taken: Array<[number, number]> = [];
	for (const [re, seconds] of [
		[HOUR_AND_HALF, 5400],
		[HALF_HOUR, 1800],
	] as const) {
		for (const m of text.matchAll(re)) {
			matches.push({
				start: m.index,
				end: m.index + m[0].length,
				seconds,
				unit: 60,
			});
			taken.push([m.index, m.index + m[0].length]);
		}
	}
	for (const m of text.matchAll(PATTERN)) {
		const start = m.index;
		const end = start + m[0].length;
		if (taken.some(([a, b]) => start < b && end > a)) continue;
		const a = value(m[1]!);
		const b = m[2] !== undefined ? value(m[2]) : null;
		// "a" and "an" only count directly before a unit ("an hour"), never in a range.
		if (a === null || (b === null && m[2] !== undefined)) continue;
		const unit = unitSeconds(m[3]!);
		matches.push({
			start,
			end,
			seconds: Math.round(a * unit),
			...(b !== null ? { upTo: Math.round(b * unit) } : {}),
			unit,
		});
	}
	matches.sort((x, y) => x.start - y.start);
	// "1 hour 30 minutes", "1 hr and 15 mins": one duration.
	const merged: Match[] = [];
	for (const m of matches) {
		const prev = merged.at(-1);
		if (
			prev &&
			prev.upTo === undefined &&
			m.upTo === undefined &&
			prev.unit > m.unit &&
			/^\s*(?:and\s*|,\s*)?$/i.test(text.slice(prev.end, m.start))
		) {
			merged[merged.length - 1] = {
				...prev,
				end: m.end,
				seconds: prev.seconds + m.seconds,
				unit: m.unit,
			};
			continue;
		}
		merged.push(m);
	}
	return merged
		.filter((m) => m.seconds > 0)
		.map((m) => ({
			seconds: m.seconds,
			...(m.upTo !== undefined && m.upTo > m.seconds
				? { upToSeconds: m.upTo }
				: {}),
		}));
}

export const MAX_SUGGESTED_SECONDS = 24 * 60 * 60;

/** The durations to offer for a step's text, in order and without repeats. */
export function durationsFromText(text: string): FoundDuration[] {
	// Strip Markdown emphasis so "**10** minutes" still reads as a duration.
	const seen = new Set<number>();
	return findDurations(text.replace(/[*_`]/g, "")).filter((d) => {
		if (d.seconds > MAX_SUGGESTED_SECONDS || seen.has(d.seconds)) return false;
		seen.add(d.seconds);
		return true;
	});
}
