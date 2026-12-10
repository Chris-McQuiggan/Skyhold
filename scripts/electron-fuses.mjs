// Sets Electron fuses in a copy of its binary (https://www.electronjs.org/docs/latest/tutorial/fuses).
// The fuse wire is a sentinel string, a version byte (1), a length byte, then one character for
// each fuse: "0" off, "1" on, "r" removed.
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";

const SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
/** Positions in the version 1 wire. */
export const FUSES = { runAsNode: 0, cookieEncryption: 1 };

/** Offsets of every fuse wire in the binary; throws unless there is at least one known one. */
function wires(binary) {
	const found = [];
	for (
		let at = binary.indexOf(SENTINEL);
		at >= 0;
		at = binary.indexOf(SENTINEL, at + SENTINEL.length)
	) {
		const start = at + SENTINEL.length;
		if (binary[start] !== 1) throw new Error("Unknown Electron fuse version");
		found.push({ first: start + 2, length: binary[start + 1] });
	}
	if (!found.length) throw new Error("No Electron fuse wire in this file");
	return found;
}

export function readFuse(path, index) {
	const binary = readFileSync(path);
	return wires(binary).map((w) => String.fromCharCode(binary[w.first + index]));
}

/** Turn a fuse on. Replaces the file rather than writing into it, so a hard link is not changed. */
export function enableFuse(path, index) {
	const binary = readFileSync(path);
	for (const w of wires(binary)) {
		if (index >= w.length || ![0x30, 0x31].includes(binary[w.first + index]))
			throw new Error(`Electron fuse ${index} cannot be set`);
		binary[w.first + index] = 0x31;
	}
	const { mode } = statSync(path);
	writeFileSync(`${path}.fused`, binary, { mode });
	renameSync(`${path}.fused`, path);
}
