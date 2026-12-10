/**
 * M1 exit check: packages/core imports nothing from Electron or Vue (design 3.2, ADR-013).
 * Walks the import graph from every source file, following relative imports and workspace
 * packages, and fails on any forbidden module.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const FORBIDDEN =
	/^(electron|vue|@vue\/|vue-i18n|@skyhold\/(ui|ui-kit|shell))(\/|$)/;
const IMPORT =
	/(?:import|export)\s[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory()
			? files(join(dir, e.name))
			: /\.(ts|mts|js|mjs)$/.test(e.name)
				? [join(dir, e.name)]
				: [],
	);
}

const WORKSPACE: Record<string, string> = {
	"@skyhold/sdk": join(root, "packages/sdk/src"),
};

function importsOf(file: string): string[] {
	const text = readFileSync(file, "utf8");
	return [...text.matchAll(IMPORT)]
		.map((m) => m[1] ?? m[2] ?? m[3]!)
		.filter(Boolean);
}

describe("architecture", () => {
	it("keeps Electron and Vue out of packages/core, including through workspace packages", () => {
		const queue = [...files(join(root, "packages/core/src"))];
		const seen = new Set<string>();
		const violations: string[] = [];
		while (queue.length) {
			const file = queue.pop()!;
			if (seen.has(file)) continue;
			seen.add(file);
			for (const spec of importsOf(file)) {
				if (FORBIDDEN.test(spec))
					violations.push(`${file.slice(root.length + 1)} imports ${spec}`);
				else if (spec in WORKSPACE) queue.push(...files(WORKSPACE[spec]!));
			}
		}
		expect(seen.size).toBeGreaterThan(10);
		expect(violations).toEqual([]);
	});
});
