/**
 * Ambient month view titles (design 8.3, ADR-024): one text size for the whole grid, the
 * largest at which the busiest day's events all fit, never below the configured minimum. At the
 * minimum a day that still overflows shows what fits, then "+n more" on the last line.
 */

export interface MonthFitInput {
	/** Height available for event lines in one cell, in CSS px (0 when not measured yet). */
	cellHeightPx: number;
	/** Most events on any day shown. */
	busiest: number;
	/** The element's normal event size: titles never grow past it. */
	maxPx: number;
	/** The configured smallest title size. */
	minPx: number;
	/** Line height as a multiple of the font size. */
	lineHeight: number;
	/** Fixed px per line on top of the text: padding and the gap to the next line. */
	linePaddingPx: number;
}

export interface MonthFit {
	sizePx: number;
	/** How many lines fit in a cell at that size. */
	lines: number;
}

/** Lines that fit when unmeasured (tests, first render). */
const UNMEASURED_LINES = 2;

export function fitMonthTitles(input: MonthFitInput): MonthFit {
	const min = Math.min(input.minPx, input.maxPx);
	const lineAt = (size: number) =>
		size * input.lineHeight + input.linePaddingPx;
	if (input.cellHeightPx <= 0) return { sizePx: min, lines: UNMEASURED_LINES };
	const linesAt = (size: number) =>
		Math.max(0, Math.floor(input.cellHeightPx / lineAt(size)));
	for (let size = Math.floor(input.maxPx); size > min; size--)
		if (linesAt(size) >= input.busiest)
			return { sizePx: size, lines: linesAt(size) };
	return { sizePx: min, lines: linesAt(min) };
}

/** How many events a day shows, leaving the last line for "+n more" when it overflows. */
export function eventsShown(count: number, lines: number): number {
	if (count <= lines) return count;
	return Math.max(0, lines - 1);
}
