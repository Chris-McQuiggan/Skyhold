import { linkSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// A build script without types.
const script = pathToFileURL(
	resolve(import.meta.dirname, "../../../scripts/electron-fuses.mjs"),
).href;
const { enableFuse, readFuse, FUSES } = (await import(script)) as {
	enableFuse(path: string, index: number): void;
	readFuse(path: string, index: number): string[];
	FUSES: { runAsNode: number; cookieEncryption: number };
};

const wire = (text: string, version = 1) =>
	Buffer.concat([
		Buffer.from("before dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"),
		Buffer.from([version, text.length]),
		Buffer.from(text + " after"),
	]);
const file = (data: Buffer) => {
	const p = join(mkdtempSync(join(tmpdir(), "sky-fuse-")), "electron");
	writeFileSync(p, data);
	return p;
};

describe("Electron fuses in the package (ADR-014)", () => {
	it("turns on cookie encryption only, leaving a hard-linked original alone", () => {
		const p = file(wire("10011"));
		linkSync(p, `${p}.store`);
		enableFuse(p, FUSES.cookieEncryption);
		expect(readFileSync(p)).toEqual(wire("11011"));
		expect(readFileSync(`${p}.store`)).toEqual(wire("10011"));
		expect(readFuse(p, FUSES.runAsNode)).toEqual(["1"]);
	});

	it("refuses a file it does not understand", () => {
		for (const bad of [
			Buffer.from("no wire"),
			wire("10", 2),
			wire("1"),
			wire("1r"),
		])
			expect(() => enableFuse(file(bad), FUSES.cookieEncryption)).toThrow();
	});
});
