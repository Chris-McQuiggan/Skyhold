import { gunzipSync, gzipSync } from "node:zlib";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryDocumentStore } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	applyPendingUndo,
	compareVersions,
	createBackup,
	keepSafetyCopy,
	parseBackup,
	restoredConfig,
	scheduleUndo,
	summarise,
} from "../src/backup";
import { harness, NEW_PASSWORD, type Harness } from "./admin-helpers";

const VERSIONS = { settings: 1, widgets: 1, photos: 1, pin: 1, timers: 1 };
const current = { appVersion: "1.0.0", documentVersions: VERSIONS };
const SECRET = "very-secret-token-value";

function docs() {
	const d = new MemoryDocumentStore();
	d.write("settings", 1, { theme: "dark" });
	d.write("widgets", 1, {
		templates: [],
		instances: {},
		current: { bands: [] },
	});
	d.write("pin", 1, { salt: "s", hash: "pin-hash", iterations: 1 });
	d.write("admin", 1, {
		salt: "s",
		hash: "admin-hash",
		iterations: 1,
		changedAt: 1,
	});
	d.write("admin.audit", 1, { records: [{ address: "192.168.1.9" }] });
	d.write("timers", 1, { timers: [] });
	return d;
}

const make = (passphrase?: string) =>
	createBackup({
		documents: docs(),
		configText: '{ "instanceId": "kitchen", "plugins": [] }',
		credentials: { "plugin:ha/token": { value: SECRET, at: 1 } },
		...(passphrase ? { passphrase } : {}),
		appVersion: "1.0.0",
		instanceId: "kitchen",
		hostname: "hub",
		now: 1000,
	});

describe("backup file", () => {
	it("holds settings, layouts and configuration, and no secrets without a passphrase", async () => {
		const data = await make();
		const text = gunzipSync(data).toString();
		for (const absent of [
			SECRET,
			"pin-hash",
			"admin-hash",
			"192.168.1.9",
			'"timers"',
		])
			expect(text).not.toContain(absent);
		const file = parseBackup(data, current);
		expect(Object.keys(file.documents).sort()).toEqual(["settings", "widgets"]);
		expect(summarise(file)).toEqual({
			createdAt: 1000,
			appVersion: "1.0.0",
			instanceId: "kitchen",
			hostname: "hub",
			settings: true,
			layouts: true,
			pluginInstances: 0,
			credentialsIncluded: false,
		});
	});

	it("seals credentials, the PIN and the admin hash under a passphrase", async () => {
		const data = await make("a good passphrase");
		const text = gunzipSync(data).toString();
		expect(text).not.toContain(SECRET);
		expect(text).not.toContain("pin-hash");
		expect(text).not.toContain("admin-hash");
		expect(summarise(parseBackup(data, current)).credentialsIncluded).toBe(
			true,
		);
		await expect(make("short")).rejects.toMatchObject({ code: "passphrase" });
	});

	it("refuses files that are not backups or come from a newer hub", async () => {
		expect(() => parseBackup(Buffer.from("nope"), current)).toThrow(
			/not a Skyhold backup/,
		);
		const data = await make();
		expect(() =>
			parseBackup(data, { ...current, appVersion: "0.9.0" }),
		).toThrow(/newer/);
		const file = JSON.parse(gunzipSync(data).toString());
		file.documents.settings.schemaVersion = 2;
		expect(() => parseBackup(gzipSync(JSON.stringify(file)), current)).toThrow(
			/newer/,
		);
		const extra = JSON.parse(gunzipSync(data).toString());
		extra.documents.admin = { schemaVersion: 1, value: {} };
		expect(() => parseBackup(gzipSync(JSON.stringify(extra)), current)).toThrow(
			/unexpected/,
		);
		const listed = JSON.parse(gunzipSync(data).toString());
		listed.config = "[]";
		const parsed = parseBackup(gzipSync(JSON.stringify(listed)), current);
		// An empty configuration would replace this hub's own.
		expect(() => restoredConfig(parsed.config, {})).toThrow(
			/configuration is not valid/,
		);
		expect(compareVersions("1.10.0", "1.9.3")).toBe(1);
		expect(compareVersions("1.0.0-beta", "1.0.0")).toBe(0);
	});
});

describe("restore through the admin remote", () => {
	let h: Harness;
	afterEach(() => h?.cleanup());

	async function setup() {
		h = await harness();
		const s = await h.ready();
		await h.services.credentials!.set("plugin:ha", "token", SECRET);
		h.documents.write("settings", 1, { theme: "dark" });
		h.documents.write("pin", 1, { salt: "s", hash: "old-pin", iterations: 1 });
		return s;
	}
	const upload = (s: string, data: Uint8Array) =>
		h.host.handle(h.ctx({ sessionId: s }), {
			kind: "upload",
			name: "backup",
			data,
		});

	it("exports, then restores with the passphrase, keeping the admin section and a safety copy", async () => {
		const s = await setup();
		const exported = await h.op(s, "backup.export", {
			passphrase: "a good passphrase",
		});
		expect(exported).toMatchObject({
			ok: true,
			download: { contentType: "application/gzip" },
		});
		// Pending debounced writes reach the database before it is read.
		expect(h.calls).toContain("flush");
		const file = (exported as unknown as { download: { body: Buffer } })
			.download.body;
		expect(gunzipSync(file).toString()).not.toContain(SECRET);

		// Things change after the backup.
		h.documents.write("settings", 1, { theme: "light" });
		await h.services.credentials!.set("plugin:ha", "token", "changed");
		const read = (await h.op(s, "config.read")) as {
			result: { revision: string };
		};
		expect(
			await h.op(s, "config.update", {
				revision: read.result.revision,
				config: {
					instanceId: "changed",
					admin: { sessionIdleMinutes: 45, allowFrom: ["192.168.0.0/16"] },
				},
			}),
		).toMatchObject({ ok: true });

		const inspected = (await upload(s, file)) as {
			ok: true;
			result: { uploadId: string; summary: { credentialsIncluded: boolean } };
		};
		expect(inspected).toMatchObject({
			ok: true,
			result: { summary: { credentialsIncluded: true } },
		});
		const { uploadId } = inspected.result;

		const wrong = await h.op(s, "backup.restore", {
			uploadId,
			passphrase: "wrong passphrase",
		});
		expect(wrong).toMatchObject({ ok: false, code: "wrong-passphrase" });
		expect(h.documents.read("settings")!.value).toEqual({ theme: "light" });
		expect(existsSync(join(h.dir, "restore-backup"))).toBe(false);
		expect(await h.op(s, "backup.restore", { uploadId })).toMatchObject({
			code: "passphrase",
		});

		const ok = await h.op(s, "backup.restore", {
			uploadId,
			passphrase: "a good passphrase",
		});
		expect(ok).toMatchObject({ ok: true, result: { restarting: true } });
		expect(h.documents.read("settings")!.value).toEqual({ theme: "dark" });
		expect(h.documents.read("pin")!.value).toMatchObject({ hash: "old-pin" });
		expect(h.services.credentials!.get("plugin:ha", "token")).toBe(SECRET);
		const config = readFileSync(join(h.dir, "config.jsonc"), "utf8");
		expect(config).not.toContain('"changed"');
		// The current admin section stays.
		expect(config).toContain('"sessionIdleMinutes": 45');
		expect(h.calls).toEqual(expect.arrayContaining(["stopCore"]));
		await new Promise((r) => setTimeout(r, 5));
		expect(h.calls).toContain("restartHub");
		expect(existsSync(join(h.dir, "restore-backup"))).toBe(true);
		expect((await h.op(s, "backup.status")) as unknown).toMatchObject({
			result: { lastSafetyCopyAt: expect.any(Number) },
		});
		const audit = JSON.stringify(h.host.audit.list());
		expect(audit).toContain("backup.restore");
		expect(audit).not.toContain("a good passphrase");
		expect(JSON.stringify(h.logs.list())).not.toContain("a good passphrase");
	});

	it("carries the order of Apps, and a moved element's identity, and puts them back", async () => {
		const s = await setup();
		const settings = { theme: "dark", appOrder: ["draw", "photos"] };
		const slot = {
			id: "s1",
			weight: 1,
			element: "photos",
			instanceId: "el-ambient-photos-photos",
		};
		const widgets = {
			templates: [{ id: "ambient", bands: [{ id: "b1", slots: [slot] }] }],
			instances: {},
			current: { bands: [] },
		};
		h.documents.write("settings", 1, settings);
		h.documents.write("widgets", 1, widgets);
		const exported = (await h.op(s, "backup.export", {})) as unknown as {
			download: { body: Buffer };
		};
		h.documents.write("settings", 1, { theme: "dark", appOrder: [] });
		h.documents.write("widgets", 1, { ...widgets, templates: [] });
		const { result } = (await upload(s, exported.download.body)) as {
			result: { uploadId: string };
		};
		expect(
			await h.op(s, "backup.restore", {
				uploadId: result.uploadId,
				withoutCredentials: true,
			}),
		).toMatchObject({ ok: true });
		expect(h.documents.read("settings")!.value).toEqual(settings);
		expect(h.documents.read("widgets")!.value).toEqual(widgets);
	});

	it("restores without credentials, leaving the store and PIN alone", async () => {
		const s = await setup();
		const exported = (await h.op(s, "backup.export", {})) as unknown as {
			download: { body: Buffer };
		};
		await h.services.credentials!.set("plugin:ha", "token", "kept");
		const { result } = (await upload(s, exported.download.body)) as {
			result: { uploadId: string };
		};
		expect(
			await h.op(s, "backup.restore", {
				uploadId: result.uploadId,
				withoutCredentials: true,
			}),
		).toMatchObject({ ok: true });
		expect(h.services.credentials!.get("plugin:ha", "token")).toBe("kept");
		expect(h.documents.read("pin")!.value).toMatchObject({ hash: "old-pin" });
	});

	it("needs re-auth to upload and to restore", async () => {
		const s = await setup();
		const exported = (await h.op(s, "backup.export", {})) as unknown as {
			download: { body: Buffer };
		};
		h.clock.t += 6 * 60_000;
		expect(await upload(s, exported.download.body)).toMatchObject({
			code: "reauth-required",
		});
		expect(await h.op(s, "backup.export", {})).toMatchObject({
			code: "reauth-required",
		});
		await h.host.handle(h.ctx({ sessionId: s }), {
			kind: "reauth",
			password: NEW_PASSWORD,
		});
		expect(await upload(s, Buffer.from("junk"))).toMatchObject({
			code: "not-a-backup",
		});
	});
});

describe("safety copy and undo", () => {
	let dir: string;
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("keeps the newest two copies and puts one back at the next start", async () => {
		dir = mkdtempSync(join(tmpdir(), "sky-undo-"));
		writeFileSync(join(dir, "skyhold.db"), "db-before");
		writeFileSync(join(dir, "config.jsonc"), "config-before");
		const db = async (p: string) =>
			writeFileSync(p, readFileSync(join(dir, "skyhold.db")));
		await keepSafetyCopy(dir, db, 1);
		await keepSafetyCopy(dir, db, 2);
		await keepSafetyCopy(dir, db, 3);
		expect(existsSync(join(dir, "restore-backup", "1"))).toBe(false);
		// The restore changes things, and adds a credential file the copy did not have.
		writeFileSync(join(dir, "skyhold.db"), "db-after");
		writeFileSync(join(dir, "skyhold.db-wal"), "wal");
		writeFileSync(join(dir, "config.jsonc"), "config-after");
		writeFileSync(join(dir, "credentials.json"), "{}");
		expect(applyPendingUndo(dir)).toBeNull();
		expect(scheduleUndo(dir)).toBe(3);
		expect(applyPendingUndo(dir)).toMatch(/undone/);
		expect(readFileSync(join(dir, "skyhold.db"), "utf8")).toBe("db-before");
		expect(readFileSync(join(dir, "config.jsonc"), "utf8")).toBe(
			"config-before",
		);
		expect(existsSync(join(dir, "skyhold.db-wal"))).toBe(false);
		expect(existsSync(join(dir, "credentials.json"))).toBe(false);
		expect(applyPendingUndo(dir)).toBeNull();
	});

	it("refuses an undo with no copy", () => {
		dir = mkdtempSync(join(tmpdir(), "sky-undo-"));
		mkdirSync(join(dir, "restore-backup"));
		expect(() => scheduleUndo(dir)).toThrow(/no restore/);
	});
});
