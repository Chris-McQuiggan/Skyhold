/**
 * How the timers element uses its slot. Rows and buttons never shrink below the touch size, so
 * a short slot shows fewer rows instead: whatever does not get a row becomes a chip.
 * Sizes are CSS px and match the styles in AmbientTimers.vue.
 */
const ROW = 72;
const HIT = 64;
const GAP = 12;
const PADDING_BLOCK = 16;
const PADDING_INLINE = 24;
const TWO_COLUMNS_MIN = 800;
const PROMINENT = 2;
const STARTER_MIN = 120;
const TITLE = 36;

export interface TimersFit {
	/** How many timers get a row with their own buttons. */
	prominent: number;
	columns: 1 | 2;
	/** The rest: a strip of chips under the rows, or one "+n" button when there is no room. */
	rest: "none" | "strip" | "more";
}

/** A size of 0 means not measured yet: assume there is room. */
export function fitTimers(
	width: number,
	height: number,
	count: number,
	done: number,
): TimersFit {
	const inner = height > 0 ? height - PADDING_BLOCK : Infinity;
	for (let prominent = Math.min(PROMINENT, count); prominent > 0; prominent--) {
		const columns = prominent > 1 && width >= TWO_COLUMNS_MIN ? 2 : 1;
		const lines = Math.ceil(prominent / columns);
		const footer = count > prominent || done > 1;
		const needed = lines * (ROW + GAP) - GAP + (footer ? GAP + HIT : 0);
		if (needed <= inner)
			return { prominent, columns, rest: footer ? "strip" : "none" };
	}
	return {
		prominent: Math.min(1, count),
		columns: 1,
		rest: count > 1 ? "more" : "none",
	};
}

export interface StartersFit {
	title: boolean;
	/** Too many to show at once: swipe sideways through this many rows. 0 is a plain grid. */
	stripRows: number;
}

/** `count` includes Custom…, which stays in view beside the strip. */
export function fitStarters(
	width: number,
	height: number,
	count: number,
): StartersFit {
	if (height <= 0) return { title: true, stripRows: 0 };
	const inner = height - PADDING_BLOCK;
	const columns = Math.max(
		1,
		Math.floor((width - PADDING_INLINE + GAP) / (STARTER_MIN + GAP)),
	);
	const block = (rows: number) => rows * (HIT + GAP) - GAP;
	const rows = Math.ceil(count / columns);
	if (block(rows) <= inner)
		return { title: block(rows) + TITLE <= inner, stripRows: 0 };
	const stripRows = block(2) <= inner ? 2 : 1;
	return { title: block(stripRows) + TITLE <= inner, stripRows };
}
