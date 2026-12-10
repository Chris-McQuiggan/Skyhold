/**
 * Microwave-style time entry: digits fill from the right into hours, minutes and seconds, so
 * "130" is 1:30 and "500" is 5:00. Minutes and seconds may exceed 59 ("90" is 90 seconds).
 */
export const MAX_DIGITS = 6;

export function parseEntry(digits: string): {
	h: number;
	m: number;
	s: number;
	ms: number;
} {
	const padded = digits.padStart(MAX_DIGITS, "0").slice(-MAX_DIGITS);
	const h = Number(padded.slice(0, 2));
	const m = Number(padded.slice(2, 4));
	const s = Number(padded.slice(4, 6));
	return { h, m, s, ms: ((h * 60 + m) * 60 + s) * 1000 };
}

/** "1:05:00" or "05:30": what the entry reads as, digit groups kept as typed. */
export function formatEntry(digits: string): string {
	const { h, m, s } = parseEntry(digits);
	const two = (n: number) => String(n).padStart(2, "0");
	return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}
