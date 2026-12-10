/**
 * A QR symbol as rounded shapes for an SVG, with a clear circle in the middle for an icon.
 * Modules that touch join up, and only their outer corners are rounded, so every module's centre
 * keeps its colour. The circle hides far less than error correction level H restores.
 */

export interface QrShape {
	size: number;
	/** The data modules. */
	modules: string;
	/** The three corner squares (even-odd fill). */
	finders: string;
	/** The radius kept clear around the middle. */
	clear: number;
}

const FINDER = 7;
/** The clear circle's diameter as a part of the symbol's side: about 5% of its area. */
const CLEAR_PART = 0.25;

/** A closed rounded rectangle; radii from the top left, clockwise. */
function rounded(
	x: number,
	y: number,
	side: number,
	[a, b, c, d]: readonly [number, number, number, number],
): string {
	const arc = (r: number, dx: number, dy: number) =>
		r ? `a${r} ${r} 0 0 1 ${dx * r} ${dy * r}` : "";
	return (
		`M${x + a} ${y}h${side - a - b}${arc(b, 1, 1)}` +
		`v${side - b - c}${arc(c, -1, 1)}h${-(side - c - d)}${arc(d, -1, -1)}` +
		`v${-(side - d - a)}${arc(a, 1, -1)}z`
	);
}

export function qrShape(matrix: boolean[][]): QrShape {
	const size = matrix.length;
	const middle = size / 2;
	const clear = (size * CLEAR_PART) / 2;
	const inFinder = (x: number, y: number) =>
		(y < FINDER && (x < FINDER || x >= size - FINDER)) ||
		(y >= size - FINDER && x < FINDER);
	const dark = (x: number, y: number) =>
		matrix[y]?.[x] === true &&
		!inFinder(x, y) &&
		Math.hypot(x + 0.5 - middle, y + 0.5 - middle) > clear + 0.5;
	let modules = "";
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			if (!dark(x, y)) continue;
			const up = dark(x, y - 1);
			const right = dark(x + 1, y);
			const down = dark(x, y + 1);
			const left = dark(x - 1, y);
			const r = (joined: boolean) => (joined ? 0 : 0.45);
			modules += rounded(x, y, 1, [
				r(up || left),
				r(up || right),
				r(down || right),
				r(down || left),
			]);
		}
	const all = (r: number) => [r, r, r, r] as const;
	const finders = [
		[0, 0],
		[size - FINDER, 0],
		[0, size - FINDER],
	]
		.map(
			([x, y]) =>
				rounded(x!, y!, 7, all(2)) +
				rounded(x! + 1, y! + 1, 5, all(1.2)) +
				rounded(x! + 2, y! + 2, 3, all(0.9)),
		)
		.join("");
	return { size, modules, finders, clear };
}
