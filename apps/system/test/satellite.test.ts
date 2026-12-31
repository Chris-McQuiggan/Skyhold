import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHelper, type Runner } from "../src/operations";
import type { HelperOp, SatelliteStatus } from "../src/protocol";

const KEY = `${"A".repeat(43)}=`;

let root: string;
let home: string;
let calls: string[][];
/** What the fake computer does. */
let user: boolean;
let active: boolean;
let restarts: number;
let broken: Set<string>;
let fetchFails: boolean;
let aptFails: boolean;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "sky-satellite-"));
	home = join(root, "satellite");
	calls = [];
	user = false;
	active = false;
	restarts = 0;
	broken = new Set();
	fetchFails = false;
	aptFails = false;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const link = (name: string, to: string) => {
	rmSync(join(home, name), { force: true });
	symlinkSync(`versions/${to}`, join(home, name));
};
const linked = async (name: string) => {
	const s = await status();
	return name === "current" ? s.release : s.previous;
};

const run: Runner = async (command, args) => {
	calls.push([command, ...args]);
	const ok = { code: 0, stdout: "", stderr: "" };
	const no = { code: 1, stdout: "", stderr: "it went wrong" };
	if (command === "apt-get") return aptFails ? no : ok;
	if (command === "getent") return user ? ok : no;
	if (command === "useradd") user = true;
	if (command === "userdel") user = false;
	if (command === "install") mkdirSync(args.at(-1)!, { recursive: true });
	if (command === "journalctl")
		return { ...ok, stdout: "Fetching\nThe release is not as expected\n" };
	if (command === "systemctl") {
		const [verb, unit] = args;
		const release = /install@(.+)\.service/.exec(unit ?? "")?.[1];
		if (verb === "start" && release === "back") {
			link("current", (await linked("previous"))!);
			rmSync(join(home, "previous"));
		} else if (verb === "start" && release) {
			if (fetchFails) return no;
			const before = await linked("current");
			if (before && before !== release) link("previous", before);
			link("current", release);
		} else if (verb === "restart")
			active = !broken.has((await linked("current"))!);
		else if (verb === "disable") active = false;
		else if (verb === "show")
			return {
				...ok,
				stdout: `ActiveState=${active ? "active" : "activating"}\nNRestarts=${restarts}\n`,
			};
	}
	return ok;
};

const make = (runner: Runner = run) =>
	createHelper({
		run: runner,
		arch: "amd64",
		paths: {
			incoming: join(root, "incoming"),
			store: join(root, "store"),
			publicKey: join(root, "key.pub"),
			kioskEnv: join(root, "kiosk.env"),
			drm: join(root, "drm"),
			satelliteHome: home,
			satelliteEnv: join(root, "etc", "satellite.env"),
		},
		now: () => 42,
		wait: async () => {},
	});
const call = async (op: HelperOp, args?: Record<string, unknown>) =>
	make()({ op, args });
const status = async () => {
	const r = await call("satellite.status");
	if (!r.ok) throw new Error(r.message);
	return r.result as SatelliteStatus;
};
const install = (release: string, name?: string) =>
	call("satellite.install", { release, ...(name ? { name } : {}) });

describe("the voice satellite (ADR-048)", () => {
	it("is not there at first", async () => {
		expect(await status()).toEqual({
			release: null,
			previous: null,
			name: null,
			running: false,
			busy: false,
			last: null,
		});
	});

	it("installs a release under its own user and says how it went", async () => {
		const r = await install("2.2.1", "Kitchen hub");
		expect(r).toMatchObject({
			ok: true,
			result: {
				release: "2.2.1",
				name: "Kitchen hub",
				running: true,
				last: { ok: true, release: "2.2.1", at: 42 },
			},
		});
		const done = calls.map((c) => c.join(" "));
		expect(done.find((c) => c.startsWith("apt-get"))).toContain("--no-remove");
		expect(done.find((c) => c.startsWith("useradd"))).toContain("nologin");
		expect(done).toContain(
			"systemctl start skyhold-satellite-install@2.2.1.service",
		);
		expect(done).toContain("systemctl enable skyhold-satellite.service");
		// Nothing of the release is run by root.
		expect(
			calls.flat().some((a) => a.includes("skyhold-satellite-install ")),
		).toBe(false);
	});

	it("takes only releases and plain names", async () => {
		for (const release of ["2.2", "latest", "back", "../2.2.1", "2.2.1 ", 2])
			expect(
				await call("satellite.install", { release, name: "Hub" }),
			).toMatchObject({ ok: false, code: "invalid-args" });
		for (const name of ['A" B', "$(id)", "%n", "a\nB=1", "\\", "", " a", 1])
			expect(
				await call("satellite.install", { release: "2.2.1", name }),
			).toMatchObject({ ok: false, code: "invalid-args" });
		expect(await install("2.2.1")).toMatchObject({ code: "invalid-args" });
		expect(calls).toEqual([]);
		expect(await install("2.2.1", "Küche 2")).toMatchObject({ ok: true });
	});

	it("leaves nothing behind when the first one fails", async () => {
		fetchFails = true;
		const r = await install("2.2.1", "Hub");
		expect(r).toMatchObject({ ok: false, code: "fetch-failed" });
		expect((r as { message: string }).message).toContain("not as expected");
		expect(user).toBe(false);
		expect(existsSync(home)).toBe(false);
		expect(existsSync(join(root, "etc", "satellite.env"))).toBe(false);
		expect(await status()).toMatchObject({
			release: null,
			last: { ok: false, release: "2.2.1" },
		});
		fetchFails = false;
		aptFails = true;
		expect(await install("2.2.1", "Hub")).toMatchObject({
			code: "packages-failed",
		});
	});

	it("goes back to the release before when a new one does not start", async () => {
		await install("2.2.1", "Hub");
		broken.add("2.3.0");
		expect(await install("2.3.0")).toMatchObject({
			ok: false,
			code: "start-failed",
		});
		expect(await status()).toMatchObject({
			release: "2.2.1",
			previous: null,
			running: true,
			name: "Hub",
			last: { ok: false, release: "2.3.0" },
		});
		broken.clear();
		await install("2.3.0");
		expect(await status()).toMatchObject({
			release: "2.3.0",
			previous: "2.2.1",
		});
	});

	it("takes one that keeps starting again for one that does not start", async () => {
		const flapping: Runner = (command, args, options) => {
			if (args[0] === "show") restarts++;
			return run(command, args, options);
		};
		expect(
			await make(flapping)({
				op: "satellite.install",
				args: { release: "2.2.1", name: "Hub" },
			}),
		).toMatchObject({ code: "start-failed" });
	});

	it("makes one change at a time, and keeps running meanwhile", async () => {
		let go = () => {};
		const waiting = new Promise<void>((r) => (go = r));
		const helper = make(async (command, args, options) => {
			if (command === "apt-get") await waiting;
			return run(command, args, options);
		});
		const args = { release: "2.2.1", name: "Hub" };
		const first = helper({ op: "satellite.install", args });
		expect(helper.busy()).toBe(true);
		expect(await helper({ op: "satellite.install", args })).toMatchObject({
			code: "busy",
		});
		expect(await helper({ op: "satellite.status" })).toMatchObject({
			result: { busy: true },
		});
		go();
		expect(await first).toMatchObject({ ok: true });
		expect(helper.busy()).toBe(false);
	});

	it("renames one that is there", async () => {
		expect(await call("satellite.rename", { name: "Hall" })).toMatchObject({
			code: "not-installed",
		});
		await install("2.2.1", "Hub");
		expect(await call("satellite.rename", { name: "Hall" })).toMatchObject({
			ok: true,
			result: { name: "Hall" },
		});
		expect(readFileSync(join(root, "etc", "satellite.env"), "utf8")).toContain(
			'SATELLITE_NAME="Hall"\n',
		);
	});

	it("gives the key, and nothing else that the satellite may have put there", async () => {
		await install("2.2.1", "Hub");
		const path = join(home, "encryption.key");
		const none = { ok: false, code: "no-satellite-key" };
		expect(await call("satellite.key")).toMatchObject(none);
		writeFileSync(path, `${KEY}\n`);
		expect(await call("satellite.key")).toEqual({
			ok: true,
			result: { key: KEY },
		});
		writeFileSync(path, "root:x:0:0:");
		expect(await call("satellite.key")).toMatchObject(none);
		const secret = join(root, "secret");
		writeFileSync(secret, KEY);
		rmSync(path);
		symlinkSync(secret, path);
		expect(await call("satellite.key")).toMatchObject(none);
		rmSync(path);
		mkdirSync(path);
		expect(await call("satellite.key")).toMatchObject(none);
	});

	it("is not misled by where the satellite's links point", async () => {
		await install("2.2.1", "Hub");
		link("current", "../../../etc");
		expect((await status()).release).toBeNull();
	});

	it("removes all of it", async () => {
		await install("2.2.1", "Hub");
		expect(await call("satellite.remove")).toMatchObject({
			ok: true,
			result: { release: null, name: null, running: false, last: null },
		});
		expect(user).toBe(false);
		expect(existsSync(home)).toBe(false);
	});
});
