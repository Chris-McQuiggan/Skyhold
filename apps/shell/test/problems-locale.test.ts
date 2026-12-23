import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { logTemplate } from "@skyhold/core";

/** Every health message key the hub names in its source is in the en-GB file (ADR-043). */
describe("health message keys", () => {
	it("exist for every key the core and the shell name", () => {
		const roots = [
			join(import.meta.dirname, "../src"),
			join(import.meta.dirname, "../../../packages/core/src"),
		];
		const missing: string[] = [];
		let found = 0;
		for (const root of roots)
			for (const file of readdirSync(root, { recursive: true }) as string[]) {
				if (!file.endsWith(".ts")) continue;
				const text = readFileSync(join(root, file), "utf8");
				const keys = [
					...[...text.matchAll(/"(problems(?:\.\w+)+)"/g)].map((m) => m[1]!),
					// config.ts names its keys relative to problems.config.
					...(file === "config.ts"
						? [...text.matchAll(/\bat\(\s*"([\w.]+)"/g)].map(
								(m) => `problems.config.${m[1]!}`,
							)
						: []),
					// The updater names its keys relative to problems.updates.
					...(file.endsWith("updater.ts")
						? [...text.matchAll(/\b(?:updates|fail)\(\s*"(\w+)"/g)].map(
								(m) => `problems.updates.${m[1]!}`,
							)
						: []),
				];
				for (const key of keys) {
					found++;
					if (logTemplate(key, {}) === key) missing.push(`${file}: ${key}`);
				}
			}
		expect(found).toBeGreaterThan(40);
		expect(missing).toEqual([]);
	});
});
