import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StartupGuard, WINDOW_MS } from "../src/startup-guard";

const path = () =>
	join(mkdtempSync(join(tmpdir(), "sky-startup-")), "startup.json");

describe("safe mode (design 9)", () => {
	it("starts in safe mode after three starts that did not last", () => {
		const p = path();
		for (let i = 0; i < 3; i++)
			expect(new StartupGuard(p, 1_000 + i).safeMode).toBe(false);
		const fourth = new StartupGuard(p, 1_010);
		expect(fourth.safeMode).toBe(true);
		fourth.clear();
		expect(new StartupGuard(p, 1_020).safeMode).toBe(false);
	});

	it("forgets starts that lasted, and ones long ago or in the future", () => {
		const p = path();
		for (let i = 0; i < 6; i++) {
			const g = new StartupGuard(p, 1_000 + i);
			expect(g.safeMode).toBe(false);
			g.clear();
		}
		for (let i = 0; i < 3; i++) new StartupGuard(p, 2_000);
		expect(new StartupGuard(p, 2_000 + WINDOW_MS).safeMode).toBe(false);
		// The clock was wrong, and has been set back.
		const q = path();
		for (let i = 0; i < 3; i++) new StartupGuard(q, 9_000_000);
		expect(new StartupGuard(q, 1_000).safeMode).toBe(false);
	});

	it("never stops a start: a broken or unwritable file counts as none", () => {
		const p = path();
		writeFileSync(p, "{not json");
		expect(new StartupGuard(p).safeMode).toBe(false);
		expect(new StartupGuard("/nonexistent/dir/startup.json").safeMode).toBe(
			false,
		);
	});
});
