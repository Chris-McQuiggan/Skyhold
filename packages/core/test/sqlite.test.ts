import { logText } from "../src/services/health-text";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	listSnapshots,
	SNAPSHOT_INTERVAL_MS,
	SqliteDocumentStore,
} from "../src/store/sqlite";
import { loadDocument, type DocumentType } from "../src/store/documents";

const dir = () => mkdtempSync(join(tmpdir(), "skyhold-store-"));

describe("SqliteDocumentStore", () => {
	it("writes, reads, lists and removes documents", () => {
		const { store } = SqliteDocumentStore.open(":memory:");
		store.write("plugins/ha-1", 1, { url: "http://ha.local" });
		store.write("settings", 2, { locale: "en-GB" });
		expect(store.read("settings")).toMatchObject({
			schemaVersion: 2,
			value: { locale: "en-GB" },
		});
		expect(store.list("plugins/")).toEqual(["plugins/ha-1"]);
		store.remove("settings");
		expect(store.read("settings")).toBeUndefined();
		store.close();
	});

	it("rolls back a failed transaction", () => {
		const { store } = SqliteDocumentStore.open(":memory:");
		expect(() =>
			store.transaction(() => {
				store.write("a", 1, 1);
				throw new Error("stop");
			}),
		).toThrow();
		expect(store.read("a")).toBeUndefined();
		store.close();
	});

	it("persists across reopen", () => {
		const path = join(dir(), "hub.db");
		const first = SqliteDocumentStore.open(path).store;
		first.write("widgets", 1, { ok: true });
		first.close();
		const second = SqliteDocumentStore.open(path).store;
		expect(second.read("widgets")?.value).toEqual({ ok: true });
		second.close();
	});

	it("keeps a damaged database aside and starts fresh with a notice", () => {
		const d = dir();
		const path = join(d, "hub.db");
		writeFileSync(path, "this is not a database".repeat(100));
		const { store, notice } = SqliteDocumentStore.open(path, () => 1234);
		expect(logText([notice!])).toMatch(
			/kept aside as .*hub\.db\.corrupt-1234$/,
		);
		expect(readdirSync(d)).toContain("hub.db.corrupt-1234");
		store.write("x", 1, 1);
		store.close();
	});
});

describe("snapshots (ADR-009)", () => {
	it("takes one a day, keeps seven, and restores the newest healthy one when the database is damaged", async () => {
		const dir = mkdtempSync(join(tmpdir(), "sky-snap-"));
		const snaps = join(dir, "snapshots");
		const path = join(dir, "skyhold.db");
		let t = 1_000_000;
		const { store } = SqliteDocumentStore.open(path, () => t, snaps);
		store.write("settings", 1, { theme: "dark" });
		expect(await store.snapshot(snaps)).toMatch(/skyhold-1000000\.db$/);
		expect(await store.snapshot(snaps)).toBeNull();
		store.write("settings", 1, { theme: "light" });
		for (let i = 1; i <= 8; i++) {
			t += SNAPSHOT_INTERVAL_MS;
			await store.snapshot(snaps);
		}
		expect(listSnapshots(snaps)).toHaveLength(7);
		store.close();
		// The newest snapshot is damaged too: the next one back is used.
		writeFileSync(listSnapshots(snaps)[0]!.path, "garbage");
		writeFileSync(path, "not a database");
		const reopened = SqliteDocumentStore.open(path, () => t, snaps);
		expect(logText([reopened.notice!])).toMatch(
			/snapshot from .* was restored/,
		);
		expect(reopened.store.read("settings")?.value).toEqual({ theme: "light" });
		reopened.store.close();
	});
});

describe("document migrations", () => {
	const type: DocumentType<{ name: string; size: number }> = {
		key: "doc",
		version: 3,
		migrations: {
			1: (v) => ({ name: (v as { title: string }).title }),
			2: (v) => ({ ...(v as { name: string }), size: 1 }),
		},
		isValid: (v): v is { name: string; size: number } =>
			typeof (v as { name?: unknown }).name === "string",
	};

	it("migrates step by step and refuses newer documents", () => {
		const { store } = SqliteDocumentStore.open(":memory:");
		store.write("doc", 1, { title: "a" });
		expect(loadDocument(store, type)).toEqual({
			status: "loaded",
			value: { name: "a", size: 1 },
			migrated: true,
		});
		store.write("doc", 4, {});
		expect(loadDocument(store, type)).toEqual({ status: "newer", version: 4 });
		store.close();
	});
});
