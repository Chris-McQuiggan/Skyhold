import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SqliteDocumentStore } from "@skyhold/core/store/sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { copyInWorker } from "../src/snapshot-copy";

// Node runs the worker's TypeScript directly; the shell runs the built snapshot-worker.mjs.
const entry = fileURLToPath(
	new URL("../src/snapshot-worker.ts", import.meta.url),
);
const dirs: string[] = [];
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "sky-snapcopy-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("database snapshots in a worker thread (ADR-009)", () => {
	it("copies the open database, including what is still in its WAL", async () => {
		const dir = temp();
		const path = join(dir, "skyhold.db");
		const { store } = SqliteDocumentStore.open(
			path,
			() => 1_000,
			join(dir, "s"),
		);
		store.write("settings", 1, { theme: "dark" });
		const snap = await store.snapshot(
			join(dir, "s"),
			false,
			copyInWorker(entry, path),
		);
		store.close();
		const copy = new Database(snap!, { readonly: true });
		const row = copy
			.prepare("select json from documents where key = 'settings'")
			.get() as { json: string };
		copy.close();
		expect(JSON.parse(row.json)).toEqual({ theme: "dark" });
	});

	it("fails, leaving no partial snapshot, when the database cannot be read", async () => {
		const dir = temp();
		const { store } = SqliteDocumentStore.open(
			join(dir, "skyhold.db"),
			() => 1_000,
			join(dir, "s"),
		);
		await expect(
			store.snapshot(
				join(dir, "s"),
				false,
				copyInWorker(entry, join(dir, "missing.db")),
			),
		).rejects.toThrow();
		store.close();
		expect((await import("node:fs")).readdirSync(join(dir, "s"))).toEqual([]);
	});
});
