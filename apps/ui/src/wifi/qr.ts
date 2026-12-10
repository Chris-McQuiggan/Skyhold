/**
 * A QR code encoder for short text (ISO/IEC 18004): byte mode, error correction level H,
 * versions 1 to 20 (up to 382 bytes). Level H
 * restores about 30% of the symbol, which leaves room for an icon in the middle. In-house, so the guest Wi-Fi code needs no dependency.
 */

/** Error correction codewords per block and number of blocks at level H, by version. */
const ECC = [
	17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26,
	28,
];
const BLOCKS = [
	1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25,
];
const MAX_VERSION = ECC.length;

/** Positions of the alignment patterns' centres along one axis. */
function alignment(version: number): number[] {
	if (version === 1) return [];
	const count = Math.floor(version / 7) + 2;
	const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
	const out = [6];
	for (let i = count - 2; i >= 0; i--) out.push(version * 4 + 10 - i * step);
	return out;
}

/** Codewords in a symbol: the modules left after every fixed pattern. */
function totalCodewords(version: number): number {
	let modules = (16 * version + 128) * version + 64;
	if (version >= 2) {
		const n = Math.floor(version / 7) + 2;
		modules -= (25 * n - 10) * n - 55;
		if (version >= 7) modules -= 36;
	}
	return Math.floor(modules / 8);
}

/** Multiplication in GF(256) with the QR polynomial 0x11d. */
function multiply(a: number, b: number): number {
	let z = 0;
	for (let i = 7; i >= 0; i--) {
		z = (z << 1) ^ ((z >>> 7) * 0x11d);
		z ^= ((b >>> i) & 1) * a;
	}
	return z;
}

function generator(degree: number): number[] {
	const g = new Array<number>(degree).fill(0);
	g[degree - 1] = 1;
	let root = 1;
	for (let i = 0; i < degree; i++) {
		for (let j = 0; j < degree; j++)
			g[j] = multiply(g[j]!, root) ^ (g[j + 1] ?? 0);
		root = multiply(root, 2);
	}
	return g;
}

function remainder(data: number[], divisor: number[]): number[] {
	const r = divisor.map(() => 0);
	for (const byte of data) {
		const factor = byte ^ r.shift()!;
		r.push(0);
		divisor.forEach((c, i) => (r[i]! ^= multiply(c, factor)));
	}
	return r;
}

/** The text as padded data codewords, split into blocks with error correction, interleaved. */
function codewords(bytes: Uint8Array, version: number): number[] {
	const total = totalCodewords(version);
	const ecc = ECC[version - 1]!;
	const blocks = BLOCKS[version - 1]!;
	const capacity = total - ecc * blocks;
	const bits: number[] = [];
	const put = (value: number, length: number) => {
		for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
	};
	put(0b0100, 4);
	put(bytes.length, version < 10 ? 8 : 16);
	for (const b of bytes) put(b, 8);
	put(0, Math.min(4, capacity * 8 - bits.length));
	put(0, (8 - (bits.length % 8)) % 8);
	for (let pad = 0xec; bits.length < capacity * 8; pad ^= 0xec ^ 0x11)
		put(pad, 8);
	const data: number[] = [];
	for (let i = 0; i < bits.length; i += 8)
		data.push(parseInt(bits.slice(i, i + 8).join(""), 2));

	const divisor = generator(ecc);
	const shortLength = Math.floor(total / blocks) - ecc;
	const shortBlocks = blocks - (total % blocks);
	const split: number[][] = [];
	for (let i = 0, at = 0; i < blocks; i++) {
		const length = shortLength + (i < shortBlocks ? 0 : 1);
		split.push(data.slice(at, at + length));
		at += length;
	}
	const out: number[] = [];
	for (let i = 0; i <= shortLength; i++)
		for (const block of split) if (i < block.length) out.push(block[i]!);
	const corrections = split.map((b) => remainder(b, divisor));
	for (let i = 0; i < ecc; i++) for (const c of corrections) out.push(c[i]!);
	return out;
}

const MASKS: Array<(x: number, y: number) => boolean> = [
	(x, y) => (x + y) % 2 === 0,
	(_x, y) => y % 2 === 0,
	(x) => x % 3 === 0,
	(x, y) => (x + y) % 3 === 0,
	(x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
	(x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
	(x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
	(x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a symbol is to scan: runs, 2x2 blocks, finder look-alikes and imbalance. */
function penalty(m: boolean[][]): number {
	const size = m.length;
	let score = 0;
	const lines = [...m, ...m.map((_, x) => m.map((row) => row[x]!))];
	for (const line of lines) {
		const text = line.map(Number).join("");
		for (const run of text.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
		for (const pattern of ["10111010000", "00001011101"])
			for (
				let i = text.indexOf(pattern);
				i >= 0;
				i = text.indexOf(pattern, i + 1)
			)
				score += 40;
	}
	let dark = 0;
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const v = m[y]![x]!;
			if (v) dark++;
			if (
				y + 1 < size &&
				x + 1 < size &&
				v === m[y]![x + 1] &&
				v === m[y + 1]![x] &&
				v === m[y + 1]![x + 1]
			)
				score += 3;
		}
	return (
		score + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10
	);
}

/** The symbol as rows of modules, true for dark, without the quiet zone. Throws when too long. */
export function qrMatrix(text: string): boolean[][] {
	const bytes = new TextEncoder().encode(text);
	let version = 1;
	for (; version <= MAX_VERSION; version++) {
		const capacity =
			totalCodewords(version) - ECC[version - 1]! * BLOCKS[version - 1]!;
		const header = 4 + (version < 10 ? 8 : 16);
		if (header + bytes.length * 8 <= capacity * 8) break;
	}
	if (version > MAX_VERSION)
		throw new RangeError("The text is too long for a QR code");

	const size = version * 4 + 17;
	const modules: boolean[][] = Array.from({ length: size }, () =>
		new Array<boolean>(size).fill(false),
	);
	const fixed: boolean[][] = modules.map((row) => [...row]);
	const set = (x: number, y: number, dark: boolean) => {
		modules[y]![x] = dark;
		fixed[y]![x] = true;
	};
	/** A square pattern of rings around a centre, clipped to the symbol. */
	const rings = (cx: number, cy: number, r: number, light: number[]) => {
		for (let dy = -r; dy <= r; dy++)
			for (let dx = -r; dx <= r; dx++) {
				const x = cx + dx;
				const y = cy + dy;
				if (x >= 0 && x < size && y >= 0 && y < size)
					set(x, y, !light.includes(Math.max(Math.abs(dx), Math.abs(dy))));
			}
	};
	for (let i = 0; i < size; i++) {
		set(6, i, i % 2 === 0);
		set(i, 6, i % 2 === 0);
	}
	for (const [x, y] of [
		[3, 3],
		[size - 4, 3],
		[3, size - 4],
	] as const)
		rings(x, y, 4, [2, 4]);
	const centres = alignment(version);
	const last = centres.length - 1;
	centres.forEach((x, i) =>
		centres.forEach((y, j) => {
			const onFinder =
				(i === 0 && j === 0) ||
				(i === 0 && j === last) ||
				(i === last && j === 0);
			if (!onFinder) rings(x, y, 2, [1]);
		}),
	);
	const drawFormat = (mask: number) => {
		// Level H is 10 in the format bits, before the three bits of the mask.
		const format = (0b10 << 3) | mask;
		let rem = format;
		for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
		const bits = ((format << 10) | rem) ^ 0x5412;
		const bit = (i: number) => ((bits >>> i) & 1) === 1;
		for (let i = 0; i <= 5; i++) set(8, i, bit(i));
		set(8, 7, bit(6));
		set(8, 8, bit(7));
		set(7, 8, bit(8));
		for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
		for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
		for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
		set(8, size - 8, true);
	};
	drawFormat(0);
	if (version >= 7) {
		let rem = version;
		for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
		const bits = (version << 12) | rem;
		for (let i = 0; i < 18; i++) {
			const dark = ((bits >>> i) & 1) === 1;
			const a = size - 11 + (i % 3);
			const b = Math.floor(i / 3);
			set(a, b, dark);
			set(b, a, dark);
		}
	}

	// Data goes up and down in pairs of columns from the right, around the vertical timing line.
	const data = codewords(bytes, version);
	let at = 0;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let step = 0; step < size; step++)
			for (const x of [right, right - 1]) {
				const up = ((right + 1) & 2) === 0;
				const y = up ? size - 1 - step : step;
				if (fixed[y]![x] || at >= data.length * 8) continue;
				modules[y]![x] = ((data[at >>> 3]! >>> (7 - (at & 7))) & 1) === 1;
				at++;
			}
	}

	const applyMask = (mask: number) => {
		for (let y = 0; y < size; y++)
			for (let x = 0; x < size; x++)
				if (!fixed[y]![x] && MASKS[mask]!(x, y))
					modules[y]![x] = !modules[y]![x];
	};
	let best = 0;
	let lowest = Infinity;
	for (let mask = 0; mask < MASKS.length; mask++) {
		applyMask(mask);
		drawFormat(mask);
		const score = penalty(modules);
		if (score < lowest) [best, lowest] = [mask, score];
		applyMask(mask); // Masking twice restores the data.
	}
	applyMask(best);
	drawFormat(best);
	return modules;
}
