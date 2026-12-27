import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCUMENT_VERSIONS } from "@skyhold/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLinuxKiosk } from "../src/platform/linux-kiosk";
import {
	HelperCallError,
	type HelperClient,
} from "../src/system/helper-client";
import {
	compareReleaseVersions,
	parseDataVersions,
	readsAll,
	Updater,
} from "../src/system/updater";

const keys = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const publicPem = keys.publicKey
	.export({ type: "spki", format: "pem" })
	.toString();
const TOKEN = "github_pat_not_real";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "sky-upd-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function github(
	options: { version?: string; key?: typeof keys; status?: number } = {},
) {
	const version = options.version ?? "1.2.0";
	const deb = Buffer.from(`deb ${version}`);
	const file = `skyhold_${version}_amd64.deb`;
	const sums = Buffer.from(
		`${createHash("sha256").update(deb).digest("hex")}  ${file}\n`,
	);
	const sig = sign(null, sums, (options.key ?? keys).privateKey);
	const assets: Record<number, Buffer> = { 1: deb, 2: sums, 3: sig };
	const requests: Array<{ url: string; auth: string | null }> = [];
	const fetch = (async (input: string | URL, init?: RequestInit) => {
		const url = String(input);
		const headers = new Headers(init?.headers);
		requests.push({ url, auth: headers.get("authorization") });
		// Like GitHub: an API path must name an owner and a repository, or it is not found.
		if (
			url.startsWith("https://api.github.com/") &&
			!/^https:\/\/api\.github\.com\/repos\/[\w.-]+\/[\w.-]+\/releases\//.test(
				url,
			)
		)
			return new Response("", { status: 404 });
		if (url.endsWith("/releases/latest")) {
			if (options.status) return new Response("{}", { status: options.status });
			return Response.json({
				tag_name: `v${version}`,
				body: "Release notes",
				draft: false,
				prerelease: false,
				assets: [
					{ id: 1, name: file, size: deb.length },
					{ id: 2, name: "SHA256SUMS" },
					{ id: 3, name: "SHA256SUMS.sig" },
				],
			});
		}
		const asset = /\/releases\/assets\/(\d+)$/.exec(url);
		if (asset)
			return new Response(null, {
				status: 302,
				headers: { location: `https://objects.example/${asset[1]}` },
			});
		const stored = /objects\.example\/(\d+)$/.exec(url);
		if (stored) return new Response(new Uint8Array(assets[Number(stored[1])]!));
		return new Response("", { status: 404 });
	}) as typeof globalThis.fetch;
	return { fetch, requests };
}

function fakeHelper(state: Record<string, unknown> = {}) {
	const calls: Array<[string, unknown]> = [];
	const helper: HelperClient = {
		path: "/run/test",
		call: async <T>(op: string, args?: unknown) => {
			calls.push([op, args]);
			if (op === "update.status")
				return {
					installed: null,
					previous: null,
					last: null,
					installedVersion: "1.0.0",
					...state,
				} as T;
			return {} as T;
		},
	};
	return { helper, calls };
}

const make = (
	fetch: typeof globalThis.fetch,
	helper: HelperClient | null,
	extra: Partial<ConstructorParameters<typeof Updater>[0]> = {},
) =>
	new Updater({
		repository: () => "owner/repo",
		installed: "1.0.0",
		arch: "amd64",
		updatesDir: dir,
		token: () => TOKEN,
		publicKey: () => publicPem,
		helper,
		documentVersions: { settings: 1, widgets: 2 },
		fetch,
		log: { info: () => {}, warn: () => {} },
		...extra,
	});

describe("versions", () => {
	it("orders release candidates before the release", () => {
		expect(compareReleaseVersions("1.2.0", "1.1.9")).toBe(1);
		expect(compareReleaseVersions("1.10.0", "1.9.0")).toBe(1);
		expect(compareReleaseVersions("1.2.0~rc1", "1.2.0")).toBe(-1);
		expect(compareReleaseVersions("1.2.0~rc2", "1.2.0~rc10")).toBe(-1);
		expect(compareReleaseVersions("1.2.0", "1.2.0")).toBe(0);
	});

	it("reads the data versions a package declares", () => {
		expect(parseDataVersions("settings=1 widgets=2")).toEqual({
			settings: 1,
			widgets: 2,
		});
		expect(parseDataVersions("nonsense")).toBeNull();
		// Exactly what scripts/package-deb.mjs writes, camelCase keys included (a refused
		// `hubPlayer` would block rollback).
		const declared = Object.entries(DOCUMENT_VERSIONS)
			.map(([k, v]) => `${k}=${v}`)
			.join(" ");
		expect(parseDataVersions(declared)).toEqual(DOCUMENT_VERSIONS);
		expect(
			readsAll({ settings: 1, widgets: 2 }, { settings: 1, widgets: 2 }),
		).toBe(true);
		expect(
			readsAll({ settings: 1, widgets: 1 }, { settings: 1, widgets: 2 }),
		).toBe(false);
	});
});

describe("updater (ADR-026)", () => {
	it("checks for a newer release without downloading it", async () => {
		const gh = github();
		const s = await make(gh.fetch, fakeHelper().helper).check();
		expect(s).toMatchObject({
			available: true,
			version: "1.2.0",
			notes: "Release notes",
			sizeBytes: 9,
			downloaded: false,
			canInstall: true,
			busy: false,
		});
		expect(gh.requests).toHaveLength(1);
		expect(existsSync(join(dir, "1.2.0"))).toBe(false);
	});

	it("downloads and verifies when asked to install, never sending the token to storage", async () => {
		const gh = github();
		const { helper, calls } = fakeHelper();
		const u = make(gh.fetch, helper);
		await u.check();
		const phases: string[] = [];
		const received: number[] = [];
		u.onChange(() => {
			const { phase, receivedBytes } = u.status();
			if (phase && phases.at(-1) !== phase) phases.push(phase);
			if (receivedBytes !== undefined) received.push(receivedBytes);
		});
		await u.install();
		expect(phases).toEqual(["downloading", "verifying", "installing"]);
		expect(received[0]).toBe(0);
		expect(received.at(-1)).toBe(9);
		expect(u.status()).toMatchObject({ downloaded: true, busy: false });
		expect(u.status().phase).toBeUndefined();
		expect(calls).toContainEqual(["update.install", { version: "1.2.0" }]);
		expect(existsSync(join(dir, "1.2.0", "skyhold_1.2.0_amd64.deb"))).toBe(
			true,
		);
		for (const r of gh.requests)
			if (new URL(r.url).origin === "https://objects.example")
				expect(r.auth).toBeNull();
			else expect(r.auth).toBe(`Bearer ${TOKEN}`);
	});

	it("cannot install without the helper", async () => {
		const u = make(github().fetch, null);
		expect(await u.check()).toMatchObject({
			available: true,
			canInstall: false,
		});
		await expect(u.install()).rejects.toThrow(/helper/);
	});

	it("deletes a download that fails its signature check, and reports it", async () => {
		const { helper, calls } = fakeHelper();
		const u = make(github({ key: other }).fetch, helper);
		await u.check();
		await expect(u.install()).rejects.toThrow(/signature/);
		const s = u.status();
		expect(s).toMatchObject({ downloaded: false, busy: false });
		expect(calls.some(([op]) => op === "update.install")).toBe(false);
		expect(s.problem).toMatch(/signature/);
		expect(existsSync(join(dir, "1.2.0"))).toBe(false);
	});

	it("reports no update when the release is not newer, and a refused token", async () => {
		expect(
			await make(github({ version: "1.0.0" }).fetch, null).check(),
		).toMatchObject({
			available: false,
		});
		const refused = await make(github({ status: 401 }).fetch, null).check();
		expect(refused.problem).toMatch(/refused the update token/);
		// The same in the reader's language (ADR-043).
		expect(refused.problemSays).toEqual({
			key: "problems.updates.tokenRefused",
		});
		expect(JSON.stringify(refused)).not.toContain(TOKEN);
	});

	it("checks a public repository without a token, sending no Authorization header", async () => {
		const gh = github();
		const s = await make(gh.fetch, null, { token: () => undefined }).check();
		expect(s).toMatchObject({ available: true, version: "1.2.0" });
		for (const r of gh.requests) expect(r.auth).toBeNull();
		const missing = await make(github({ status: 404 }).fetch, null, {
			token: () => undefined,
		}).check();
		expect(missing.problem).toMatch(
			/If the repository is private, set a token/,
		);
	});

	it("follows a repository changed while running", async () => {
		const gh = github();
		let repository = "owner/repo";
		const u = make(gh.fetch, fakeHelper().helper, {
			repository: () => repository,
		});
		await u.check();
		await u.install();
		repository = "someone/fork";
		await u.check();
		expect(
			gh.requests.some((r) => r.url.includes("/repos/someone/fork/")),
		).toBe(true);
		// Its files come from the repository in use, by name (the install downloaded them).
		expect(
			gh.requests.some((r) =>
				r.url.startsWith(
					"https://api.github.com/repos/owner/repo/releases/assets/",
				),
			),
		).toBe(true);
		repository = "not a repository";
		expect((await u.check()).problem).toMatch(/not valid/);
	});

	it("installs through the helper and offers rollback only when the old version reads today's data", async () => {
		mkdirSync(join(dir, "0.9.0"));
		writeFileSync(join(dir, "0.9.0", "skyhold_0.9.0_amd64.deb"), "old");
		const { helper, calls } = fakeHelper({
			previous: "0.9.0",
			last: { op: "update.install", version: "1.0.0", ok: true, at: 1 },
		});
		let field = "settings=1 widgets=2";
		const u = make(github().fetch, helper, { controlField: async () => field });
		await u.check();
		expect(u.status()).toMatchObject({
			canRollback: true,
			previous: "0.9.0",
			last: { ok: true },
		});
		await u.install();
		expect(calls).toContainEqual(["update.install", { version: "1.2.0" }]);
		field = "settings=1 widgets=1";
		await u.refreshHelper();
		expect(u.status()).toMatchObject({ canRollback: false });
		expect(u.status().rollbackBlocked).toMatch(/cannot read today's data/);
		expect(u.status().rollbackBlockedSays).toEqual({
			key: "problems.updates.rollbackCannotRead",
		});
	});

	it("rolls back through the helper, and blocks it when the old package names no data", async () => {
		mkdirSync(join(dir, "0.9.0"));
		writeFileSync(join(dir, "0.9.0", "skyhold_0.9.0_amd64.deb"), "old");
		const { helper, calls } = fakeHelper({ previous: "0.9.0" });
		const u = make(github({ version: "1.0.0" }).fetch, helper, {
			controlField: async () => null,
		});
		await u.check();
		expect(u.status().rollbackBlocked).toMatch(/does not say which data/);
		await u.rollback();
		expect(calls).toContainEqual(["update.rollback", {}]);
		expect(u.status().busy).toBe(false);
		await expect(make(github().fetch, null).rollback()).rejects.toThrow(
			/helper/,
		);
	});

	it("will not install before a check found a release, or while busy", async () => {
		const u = make(github().fetch, fakeHelper().helper);
		await expect(u.install()).rejects.toThrow(/no update this hub can install/);
		await u.check();
		const first = u.install();
		await expect(u.install()).rejects.toThrow(/already under way/);
		await expect(u.rollback()).rejects.toThrow(/already under way/);
		await first;
	});

	it("uses files it already has, and says so at the check", async () => {
		const gh = github();
		await (async () => {
			const u = make(gh.fetch, fakeHelper().helper);
			await u.check();
			await u.install();
		})();
		const before = gh.requests.length;
		const u = make(gh.fetch, fakeHelper().helper);
		expect(await u.check()).toMatchObject({ downloaded: true });
		await u.install();
		expect(gh.requests).toHaveLength(before + 1);
	});

	it("undoes its preparation for a restart only when the helper refuses", async () => {
		const run = async (code: string) => {
			const undo = vi.fn();
			const { helper } = fakeHelper();
			const call = helper.call;
			helper.call = async <T>(...args: Parameters<typeof call>) => {
				if (args[0] === "update.install") throw new HelperCallError(code, code);
				return call<T>(...args);
			};
			const u = make(github().fetch, helper, { beforeRestart: () => undo });
			await u.check();
			await expect(u.install()).rejects.toThrow(code);
			return undo.mock.calls.length;
		};
		expect(await run("install-failed")).toBe(1);
		// The helper may have been replaced by the update itself: the restart still comes.
		expect(await run("unavailable")).toBe(0);
	});

	it("logs a helper whose state cannot be read, and carries on", async () => {
		const warnings: string[] = [];
		const helper: HelperClient = {
			path: "/run/test",
			call: async () => {
				throw new Error("not running");
			},
		};
		const u = make(github({ version: "1.0.0" }).fetch, helper, {
			log: { info: () => {}, warn: (m) => void warnings.push(m) },
		});
		expect(await u.check()).toMatchObject({ available: false });
		expect(warnings).toContain(
			"Could not read the system helper's update state",
		);
	});

	it("ignores drafts and pre-releases, and names GitHub's other failures", async () => {
		const draft = (async () =>
			Response.json({ tag_name: "v9.0.0", draft: true })) as typeof fetch;
		expect(await make(draft, null).check()).toMatchObject({ available: false });
		const rc = (async () =>
			Response.json({
				tag_name: "v9.0.0-rc1",
				prerelease: true,
			})) as typeof fetch;
		expect(await make(rc, null).check()).toMatchObject({ available: false });
		const logged: string[] = [];
		const broken = await make(github({ status: 500 }).fetch, null, {
			log: { info: () => {}, warn: (message) => logged.push(message) },
		}).check();
		expect(broken.problem).toBe("GitHub answered HTTP 500");
		expect(logged).toEqual(["Update check failed"]);
		// A 404 with a token is a repository without releases, not a problem.
		const none = await make(github({ status: 404 }).fetch, null).check();
		expect(none).toMatchObject({ available: false });
		expect(none.problem).toBeUndefined();
	});

	it("refuses a release it cannot use on this hub", async () => {
		expect(
			(await make(github().fetch, null, { arch: null }).check()).problem,
		).toMatch(/not built for this architecture/);
		const warnings: string[] = [];
		const keyless = await make(github().fetch, null, {
			publicKey: () => null,
			log: { info: () => {}, warn: (message) => warnings.push(message) },
		}).check();
		// The check worked; only installing is refused, and the log says so.
		expect(keyless).toMatchObject({ available: true, canInstall: false });
		expect(keyless.problem).toMatch(
			/1\.2\.0 is available, but this hub cannot verify it.*SKYHOLD_RELEASE_KEY/,
		);
		expect(warnings).toEqual(["This hub cannot install the update"]);
		const missing = (async (input: string | URL) =>
			String(input).endsWith("/latest")
				? Response.json({ tag_name: "v1.2.0", assets: [] })
				: new Response("", { status: 404 })) as typeof fetch;
		expect((await make(missing, null).check()).problem).toMatch(
			/has no skyhold_1.2.0_amd64.deb/,
		);
	});

	it("reports a download that fails or is redirected nowhere", async () => {
		const assets = [
			{ id: 1, name: "skyhold_1.2.0_amd64.deb" },
			{ id: 2, name: "SHA256SUMS" },
			{ id: 3, name: "SHA256SUMS.sig" },
		];
		const nowhere = (async (input: string | URL) =>
			String(input).endsWith("/latest")
				? Response.json({ tag_name: "v1.2.0", assets })
				: new Response(null, { status: 302 })) as typeof fetch;
		const problem = async (fetch: typeof globalThis.fetch) => {
			const u = make(fetch, fakeHelper().helper);
			await u.check();
			expect(u.status().problem).toBeUndefined();
			await expect(u.install()).rejects.toThrow();
			return u.status().problem;
		};
		expect(await problem(nowhere)).toBe("GitHub redirected without a location");
		const failing = (async (input: string | URL) =>
			String(input).endsWith("/latest")
				? Response.json({ tag_name: "v1.2.0", assets })
				: new Response("", { status: 503 })) as typeof fetch;
		expect(await problem(failing)).toBe(
			"Downloading a release file failed (HTTP 503)",
		);
	});

	it("checks daily and installs in the quiet hour", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
		try {
			const { helper, calls } = fakeHelper();
			let now = new Date(2026, 11, 11, 3, 0).getTime();
			const u = make(github().fetch, helper, { now: () => now });
			const stop = u.schedule(3);
			await vi.advanceTimersByTimeAsync(60_000);
			// The first tick checks; the next one downloads and installs.
			await vi.waitFor(() => expect(u.status().canInstall).toBe(true));
			await vi.advanceTimersByTimeAsync(15 * 60_000);
			await vi.waitFor(() =>
				expect(calls.some(([op]) => op === "update.install")).toBe(true),
			);
			const checks = calls.filter(([op]) => op === "update.status").length;
			now += 60 * 60_000;
			await vi.advanceTimersByTimeAsync(15 * 60_000);
			// No second check within a day.
			expect(calls.filter(([op]) => op === "update.status").length).toBe(
				checks,
			);
			stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("leaves a skipped version alone in the quiet hour", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
		try {
			const { helper, calls } = fakeHelper();
			const now = new Date(2026, 11, 11, 3, 0).getTime();
			const u = make(github().fetch, helper, {
				now: () => now,
				isSkipped: (v) => v === "1.2.0",
			});
			const stop = u.schedule(3);
			await vi.advanceTimersByTimeAsync(60_000);
			await vi.waitFor(() => expect(u.status().canInstall).toBe(true));
			await vi.advanceTimersByTimeAsync(30 * 60_000);
			expect(calls.some(([op]) => op === "update.install")).toBe(false);
			stop();
			// Someone who asks for it still gets it.
			await u.install();
			expect(calls.some(([op]) => op === "update.install")).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("says when the earlier version's package is not on the hub", async () => {
		const { helper } = fakeHelper({ previous: "0.9.0" });
		const u = make(github().fetch, helper, {
			controlField: async () => "settings=1",
		});
		await u.check();
		expect(u.status()).toMatchObject({ canRollback: false });
		expect(u.status().rollbackBlocked).toMatch(/package is not on this hub/);
	});
});

describe("linux-kiosk adapter", () => {
	it("powers the output through swaymsg and reboots through the helper", async () => {
		const runs: string[][] = [];
		const { helper, calls } = fakeHelper();
		const p = createLinuxKiosk({
			helper,
			output: "HDMI-A-1",
			checkUpdates: async () => ({ available: false }),
			exec: async (c, a) => void runs.push([c, ...a]),
		});
		await p.display.setPower(false);
		await p.system.reboot();
		expect(runs).toEqual([["swaymsg", "output", "HDMI-A-1", "power", "off"]]);
		expect(calls).toContainEqual(["system.reboot", undefined]);
		await expect(p.display.setBrightness(50)).rejects.toThrow();
		const anyOutput = createLinuxKiosk({
			helper,
			output: "bad; rm -rf",
			checkUpdates: async () => ({ available: false }),
			exec: async (c, a) => void runs.push([c, ...a]),
		});
		await anyOutput.display.setPower(true);
		expect(runs.at(-1)).toEqual(["swaymsg", "output", "*", "power", "on"]);
	});

	it("powers the output without the helper, which only reboot needs", async () => {
		const runs: string[][] = [];
		const p = createLinuxKiosk({
			helper: null,
			checkUpdates: async () => ({ available: false }),
			exec: async (c, a) => void runs.push([c, ...a]),
		});
		await p.display.setPower(false);
		expect(runs).toEqual([["swaymsg", "output", "*", "power", "off"]]);
		await expect(p.system.reboot()).rejects.toThrow(/helper/);
	});
});
