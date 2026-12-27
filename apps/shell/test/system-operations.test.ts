import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandError, ExplainedError, type LogEntry } from "@skyhold/core";
import { AdminError } from "../src/admin/errors";
import type { OpContext } from "../src/admin/operations/common";
import {
	diagnosticsBundle,
	systemOperations,
} from "../src/admin/operations/system";
import type { AdminServices } from "../src/admin/services";
import { HelperCallError } from "../src/system/helper-client";

const log = (over: Partial<LogEntry>): LogEntry =>
	({
		at: 0,
		level: "info",
		scope: "core",
		message: "m",
		...over,
	}) as LogEntry;

function services(over: Record<string, unknown> = {}) {
	const s = {
		configFile: {
			read: () => ({
				exists: true,
				text: '{ "updates": { "repository": "me/fork" } }',
			}),
			prune: vi.fn(() => 2),
		},
		runningConfig: () => ({
			plugins: [
				{ instanceId: "media", plugin: "jellyfin" },
				{ instanceId: "lab", plugin: "experiment" },
				{ instanceId: "off", plugin: "immich", enabled: false },
			],
		}),
		plugins: {
			statuses: () => [
				{ instanceId: "media", pluginId: "jellyfin" },
				{ instanceId: "lab", pluginId: "experiment" },
			],
			hidden: (id: string) => id === "experiment",
			restart: vi.fn(async (id: string) => {
				if (id === "gone") throw new Error("no such");
			}),
		},
		system: {
			restartHub: vi.fn(async () => {}),
			updatesStatus: async () => ({ installed: "1" }),
			checkUpdates: async () => ({ installed: "1", checkedAt: 5 }),
		},
		health: () => ({ items: {}, overall: "ok" }),
		credentials: null,
		remoteState: () => ({ state: "running" }),
		hostStats: async () => ({ uptimeSec: 1 }),
		logs: {
			list: () => [
				log({ level: "debug", message: "Tick" }),
				log({ level: "warn", scope: "plugin:media", message: "Slow" }),
				log({
					level: "error",
					message: "Other",
					data: { host: "jellyfin.lan" },
				}),
			],
		},
		diagnostics: async () => diagnosticsBundle({ a: 1 }),
		backup: {
			status: () => ({ lastSafetyCopyAt: null }),
			export: vi.fn(async () => ({
				filename: "b.skybackup",
				body: Buffer.from("x"),
			})),
			restore: vi.fn(async () => ({ restarting: true })),
			undo: vi.fn(async () => ({ restarting: true })),
		},
		storage: {
			summary: async () => ({ parts: [] }),
			compactDatabase: vi.fn(async () => {}),
		},
		...over,
	};
	return s as unknown as AdminServices;
}
const internals = { audit: { list: vi.fn((n?: number) => [n]) } };
const ctx = () => ({ detail: undefined }) as unknown as OpContext;
const ops = (s: AdminServices) =>
	systemOperations({ services: s, internals: internals as never });
type File = {
	download: { filename: string; contentType: string; body: Buffer };
};
/** Run an operation as the admin host does, with its arguments and context. */
const run = <T = unknown>(
	op: { run: unknown },
	args: unknown,
	c: OpContext = ctx(),
): T => (op.run as (a: unknown, c: OpContext) => T)(args, c);
const failsWith = async (p: unknown, code: string, status?: number) => {
	const error = await Promise.resolve()
		.then(() => p)
		.catch((e) => e);
	expect(error).toBeInstanceOf(AdminError);
	expect(error).toMatchObject({ code, ...(status ? { status } : {}) });
};

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

describe("admin system operations", () => {
	it("lists and restarts plugin instances, never hidden ones", async () => {
		const s = services();
		const o = ops(s);
		expect(run(o["plugins.list"], {} as never, ctx())).toEqual([
			{ instanceId: "media", pluginId: "jellyfin" },
		]);
		const c = ctx();
		await run(o["plugins.restart"], { instanceId: "media" }, c);
		expect(c.detail).toBe("media");
		await failsWith(
			run(o["plugins.restart"], { instanceId: "lab" }, ctx()),
			"not-found",
			404,
		);
		await failsWith(
			run(o["plugins.restart"], { instanceId: "gone" }, ctx()),
			"not-found",
			404,
		);
	});

	it("reports updates with where they come from", async () => {
		const o = ops(services());
		expect(await run(o["updates.status"], {} as never, ctx())).toMatchObject({
			installed: "1",
			repository: "me/fork",
			defaultRepository: expect.any(String),
		});
		expect(await run(o["updates.check"], {} as never, ctx())).toMatchObject({
			checkedAt: 5,
		});
	});

	it("installs and rolls back only with the helper, turning its refusals into admin errors", async () => {
		const plain = ops(services());
		await failsWith(
			run(plain["updates.install"], {} as never, ctx()),
			"not-available",
		);
		await failsWith(
			run(plain["updates.rollback"], {} as never, ctx()),
			"not-available",
		);
		const s = services({
			system: {
				...services().system,
				installUpdate: vi.fn(async () => {
					throw new HelperCallError(
						"bad-signature",
						"The package failed its check",
					);
				}),
				rollback: vi.fn(async () => {
					throw new HelperCallError("timeout", "No answer");
				}),
			},
		});
		const o = ops(s);
		await failsWith(
			run(o["updates.install"], {} as never, ctx()),
			"bad-signature",
			400,
		);
		await failsWith(
			run(o["updates.rollback"], {} as never, ctx()),
			"timeout",
			503,
		);
	});

	it("says why a download failed, and skips a version on offer", async () => {
		const skipped: unknown[] = [];
		const o = ops(
			services({
				system: {
					...services().system,
					installUpdate: async () => {
						throw new ExplainedError(
							{
								key: "problems.updates.downloadFailed",
								params: { status: 503 },
							},
							"Downloading a release file failed (HTTP 503)",
						);
					},
					skipUpdate: (version: string, skip: boolean) => {
						if (version !== "2")
							throw new CommandError("not-available", "Not on offer");
						skipped.push([version, skip]);
					},
				},
			}),
		);
		await failsWith(
			run(o["updates.install"], {} as never, ctx()),
			"update-failed",
			400,
		);
		const c = ctx();
		await run(o["updates.skip"], { version: "2", skip: true }, c);
		expect(skipped).toEqual([["2", true]]);
		expect(c.detail).toBe("skipped 2");
		await failsWith(
			run(o["updates.skip"], { version: "3", skip: true }, ctx()),
			"not-found",
			409,
		);
		await failsWith(
			run(ops(services())["updates.skip"], { version: "2", skip: true }, ctx()),
			"not-available",
		);
	});

	it("passes other failures through unchanged", async () => {
		const o = ops(
			services({
				system: {
					...services().system,
					installUpdate: async () => {
						throw new TypeError("boom");
					},
				},
			}),
		);
		await expect(run(o["updates.install"], {} as never, ctx())).rejects.toThrow(
			TypeError,
		);
	});

	it("answers before restarting or rebooting", async () => {
		const reboot = vi.fn(async () => {});
		const s = services({
			system: {
				...services().system,
				reboot,
				osUpdates: async () => ({ pending: 0 }),
			},
		});
		const o = ops(s);
		expect(run(o["system.restart"], {} as never, ctx())).toEqual({
			restarting: true,
		});
		expect(await run(o["system.reboot"], {} as never, ctx())).toEqual({
			rebooting: true,
		});
		expect(s.system.restartHub).not.toHaveBeenCalled();
		vi.advanceTimersByTime(500);
		expect(s.system.restartHub).toHaveBeenCalled();
		expect(reboot).toHaveBeenCalled();
		expect(await run(o["osUpdates.read"], {} as never, ctx())).toEqual({
			pending: 0,
			canReboot: true,
		});
		const plain = ops(services());
		await failsWith(
			run(plain["system.reboot"], {} as never, ctx()),
			"not-available",
		);
		await failsWith(
			run(plain["osUpdates.read"], {} as never, ctx()),
			"not-available",
		);
	});

	it("applies kiosk settings through the helper, recording what changed", async () => {
		const kiosk = {
			read: async () => ({ values: {} }),
			apply: async () => ({
				changes: [
					{ key: "WLR_DRM_DEVICES", from: null, to: "/dev/dri/card1" },
					{ key: "SKYHOLD_SCALE", from: "1", to: null },
				],
			}),
			confirm: async () => ({ confirmed: true }),
			revert: async () => {
				throw new HelperCallError("unavailable", "Not running");
			},
		};
		const o = ops(services({ kiosk }));
		expect(await run(o["kiosk.read"], {} as never, ctx())).toEqual({
			values: {},
		});
		const c = ctx();
		await run(
			o["kiosk.apply"],
			{ set: { WLR_DRM_DEVICES: "/dev/dri/card1" } },
			c,
		);
		expect(c.detail).toBe(
			"WLR_DRM_DEVICES unset -> /dev/dri/card1; SKYHOLD_SCALE 1 -> unset",
		);
		// Changing the GPU needs the password again; other settings do not.
		const reauth = o["kiosk.apply"].reauth as (a: unknown) => boolean;
		expect(reauth({ set: { WLR_DRM_DEVICES: null } })).toBe(true);
		expect(reauth({ set: { SKYHOLD_SCALE: "2" } })).toBe(false);
		expect(await run(o["kiosk.confirm"], {} as never, ctx())).toEqual({
			confirmed: true,
		});
		await failsWith(
			run(o["kiosk.revert"], {} as never, ctx()),
			"unavailable",
			503,
		);
		await failsWith(
			run(ops(services())["kiosk.read"], {} as never, ctx()),
			"not-available",
		);
	});

	it("reads health with stopped instances, and host figures", async () => {
		const o = ops(services());
		const h = await run<Promise<{ stopped: unknown; credentials: unknown }>>(
			o["health.read"],
			{},
		);
		expect(h.stopped).toEqual([
			{ instanceId: "off", pluginId: "immich", enabled: false },
		]);
		expect(h.credentials).toBeNull();
		expect(await run(o["host.stats"], {} as never, ctx())).toEqual({
			uptimeSec: 1,
		});
	});

	it("filters logs by level, scope and text, including in their data", () => {
		const o = ops(services());
		const read = (f: Record<string, string>) =>
			(run(o["logs.read"], f as never, ctx()) as LogEntry[]).map(
				(e) => e.message,
			);
		expect(read({})).toEqual(["Tick", "Slow", "Other"]);
		expect(read({ level: "warn" })).toEqual(["Slow", "Other"]);
		expect(read({ scope: "plugin:" })).toEqual(["Slow"]);
		expect(read({ text: "JELLYFIN.lan" })).toEqual(["Other"]);
		const file = run<File>(o["logs.export"], { level: "error" });
		expect(file.download.contentType).toBe("application/x-ndjson");
		expect(file.download.body.toString()).toBe(
			`${JSON.stringify(log({ level: "error", message: "Other", data: { host: "jellyfin.lan" } }))}\n`,
		);
	});

	it("redacts secrets in journal lines, and keeps the last 5000", async () => {
		const lines = [
			"password=hunter2 user=ann",
			'{"token": "abc123", "ok": 1}',
			"Authorization: 'Bearer xyz'",
			"api_key=k1 and secret: s3",
			...Array.from({ length: 5000 }, (_, i) => `line ${i}`),
		];
		const o = ops(
			services({
				system: { ...services().system, journal: vi.fn(async () => lines) },
			}),
		);
		const out = await run<Promise<string[]>>(o["logs.journal"], { since: 0 });
		expect(out).toHaveLength(5000);
		expect(out[0]).toBe("line 0");
		const few = ops(
			services({
				system: {
					...services().system,
					journal: async () => lines.slice(0, 4),
				},
			}),
		);
		const shown = await run<Promise<string[]>>(few["logs.journal"], {
			since: 0,
		});
		expect(shown).toEqual([
			"password=[redacted] user=ann",
			'{"token": [redacted], "ok": 1}',
			"Authorization: [redacted]",
			"api_key=[redacted] and secret: [redacted]",
		]);
		await failsWith(
			run(ops(services())["logs.journal"], { since: 0 }, ctx()),
			"not-available",
		);
	});

	it("lists the audit log and exports diagnostics", async () => {
		const o = ops(services());
		expect(run(o["audit.list"], { limit: 3 }, ctx())).toEqual([3]);
		const file = await run<Promise<File>>(o["diagnostics.export"], {});
		expect(JSON.parse(gunzipSync(file.download.body).toString())).toEqual({
			a: 1,
		});
	});

	it("exports and restores backups, naming their errors", async () => {
		const s = services();
		const o = ops(s);
		const c = ctx();
		const file = await run<Promise<File>>(
			o["backup.export"],
			{ passphrase: "pw" },
			c,
		);
		expect(file.download.filename).toBe("b.skybackup");
		expect(c.detail).toBe("with credentials");
		const c2 = ctx();
		await run(o["backup.export"], {}, c2);
		expect(c2.detail).toBe("without credentials");
		expect(s.backup.export).toHaveBeenLastCalledWith(undefined);

		const c3 = ctx();
		await run(
			o["backup.restore"],
			{ uploadId: "abcdefgh", withoutCredentials: true },
			c3,
		);
		expect(s.backup.restore).toHaveBeenLastCalledWith("abcdefgh", {
			withoutCredentials: true,
		});
		expect(c3.detail).toBe("without credentials");
		const c4 = ctx();
		await run(
			o["backup.restore"],
			{ uploadId: "abcdefgh", passphrase: "p" },
			c4,
		);
		expect(s.backup.restore).toHaveBeenLastCalledWith("abcdefgh", {
			passphrase: "p",
		});
		expect(c4.detail).toBe("restored");

		const tooLarge = Object.assign(new Error("Too big"), {
			name: "BackupError",
			code: "too-large",
		});
		vi.mocked(s.backup.undo).mockRejectedValueOnce(tooLarge);
		await failsWith(
			run(o["backup.undoRestore"], {} as never, ctx()),
			"too-large",
			413,
		);
		const wrong = Object.assign(new Error("Wrong passphrase"), {
			name: "BackupError",
			code: "bad-passphrase",
		});
		vi.mocked(s.backup.restore).mockRejectedValueOnce(wrong);
		await failsWith(
			run(o["backup.restore"], { uploadId: "abcdefgh" }, ctx()),
			"bad-passphrase",
			400,
		);
		vi.mocked(s.backup.export).mockRejectedValueOnce(new Error("disk"));
		await expect(run(o["backup.export"], {}, ctx())).rejects.toThrow("disk");
	});

	it("summarises and tidies storage", async () => {
		const s = services();
		const o = ops(s);
		expect(await run(o["storage.summary"], {} as never, ctx())).toEqual({
			parts: [],
		});
		await failsWith(
			run(o["storage.clearUpdates"], {} as never, ctx()),
			"not-available",
		);
		const withUpdates = ops(
			services({
				storage: { ...services().storage, clearUpdates: async () => 4 },
			}),
		);
		expect(
			await run(withUpdates["storage.clearUpdates"], {} as never, ctx()),
		).toEqual({
			removed: 4,
		});
		const c = ctx();
		expect(run(o["storage.pruneConfigHistory"], { keep: 1 }, c)).toEqual({
			removed: 2,
		});
		expect(c.detail).toBe("removed 2");
		await run(o["storage.compactDatabase"], {} as never, ctx());
		expect(s.storage.compactDatabase).toHaveBeenCalled();
	});
});
