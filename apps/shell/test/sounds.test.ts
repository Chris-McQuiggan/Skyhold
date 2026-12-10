import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { listSounds, soundFileOf } from "../src/sounds";

describe("user sounds folder", () => {
	it("lists MP3 files and serves only known names from the folder", () => {
		const dir = mkdtempSync(join(tmpdir(), "sky-sounds-"));
		writeFileSync(join(dir, "Kitchen bell.mp3"), "x");
		writeFileSync(join(dir, "readme.txt"), "x");
		expect(listSounds(dir)).toEqual(["Kitchen bell.mp3"]);
		const known = (n: string) => n === "Kitchen bell.mp3";
		expect(
			soundFileOf("skyhold://ui/_sounds/Kitchen%20bell.mp3", dir, known),
		).toBe(pathToFileURL(join(dir, "Kitchen bell.mp3")).href);
		expect(
			soundFileOf("skyhold://ui/_sounds/..%2Fsecret.mp3", dir, () => true),
		).toBeNull();
		expect(
			soundFileOf("skyhold://ui/_sounds/other.mp3", dir, known),
		).toBeNull();
		expect(
			soundFileOf("https://ui/_sounds/Kitchen%20bell.mp3", dir, known),
		).toBeNull();
		expect(listSounds(join(dir, "missing"))).toEqual([]);
	});
});
