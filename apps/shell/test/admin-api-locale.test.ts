import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import apiEnGB from "../locales/en-GB/api.json";
import { AdminError, api, said } from "../src/admin/errors";

const has = (key: string): boolean => {
	let at: unknown = apiEnGB;
	for (const part of key.split(".").slice(1)) {
		if (!at || typeof at !== "object") return false;
		at = (at as Record<string, unknown>)[part];
	}
	return typeof at === "string";
};

/** The admin remote's own API text (ADR-043): every key the hub sends is in its shipped file. */
describe("admin API message keys", () => {
	it("exist for every key the shell names", () => {
		const root = join(import.meta.dirname, "../src");
		const missing: string[] = [];
		let found = 0;
		for (const file of readdirSync(root, { recursive: true }) as string[]) {
			if (!file.endsWith(".ts")) continue;
			const text = readFileSync(join(root, file), "utf8");
			const keys = [
				...[...text.matchAll(/\b(?:api|said)\(\s*"([\w.-]+)"/g)].map(
					(m) => `api.${m[1]!}`,
				),
				...[...text.matchAll(/\bnotAvailable\(\s*"(\w+)"/g)].map(
					(m) => `api.feature.${m[1]!}`,
				),
			];
			// The helper's refusals, worded by their code.
			const helper =
				/function helperSays[\s\S]*?new Set\(\[([\s\S]*?)\]\)/.exec(text);
			if (helper)
				keys.push(
					...[...helper[1]!.matchAll(/"([\w-]+)"/g)].map(
						(m) => `api.helper.${m[1]!}`,
					),
				);
			for (const key of keys) {
				found++;
				if (!has(key)) missing.push(`${file}: ${key}`);
			}
		}
		expect(found).toBeGreaterThan(60);
		expect(missing).toEqual([]);
	});

	it("word every error code the admin server answers with", () => {
		const text = ["admin/server.ts", "admin/host.ts"]
			.map((f) => readFileSync(join(import.meta.dirname, "../src", f), "utf8"))
			.join("\n");
		const codes = new Set(
			[...text.matchAll(/\b(?:code: |protocol\()"([\w-]+)"/g)].map(
				(m) => m[1]!,
			),
		);
		expect(codes.size).toBeGreaterThan(10);
		expect([...codes].filter((c) => !has(`api.code.${c}`))).toEqual([]);
	});

	it("takes the English for the log from the same shipped file", () => {
		const e = new AdminError("not-signed-in", api("signInFirst"), 401);
		expect(e.message).toBe(apiEnGB.signInFirst);
		expect(e.says).toEqual({ key: "api.signInFirst" });
		expect(said("password.tooShort", { count: 12 }).text).toBe(
			"Use at least 12 characters",
		);
		// A nested hub message is worded from the core's shipped file.
		expect(
			said("ofInstance", {
				instance: "ha",
				problem: { key: "problems.core.slow" },
			}).text,
		).toBe("ha: Running slowly");
	});
});
