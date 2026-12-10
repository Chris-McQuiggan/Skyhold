import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SPECIAL_THEMES } from "@skyhold/core";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("special themes", () => {
	it("each look the core offers has light and dark colours", () => {
		const tokens = read("packages/ui-kit/src/tokens.css");
		for (const look of SPECIAL_THEMES) {
			expect(tokens).toContain(`:root[data-look="${look}"] {`);
			expect(tokens).toContain(
				`:root[data-look="${look}"][data-theme="dark"] {`,
			);
		}
	});

	it("the admin remote names each of the core's looks", () => {
		const names = (
			JSON.parse(read("apps/admin/locales/en-GB/admin.json")) as {
				config: { specialTheme: { looks: Record<string, string> } };
			}
		).config.specialTheme.looks;
		expect(Object.keys(names).sort()).toEqual([...SPECIAL_THEMES].sort());
	});
});
