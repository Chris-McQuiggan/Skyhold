import { readFileSync } from "node:fs";
import { createCore } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import { widgetsView } from "../src/admin/hub-services";
import { HelperCallError } from "../src/system/helper-client";
import type { HostConfig } from "../src/config";
import { ConfigFile } from "../src/config-file";
import { DEFAULT_UPDATE_REPOSITORY } from "../src/config";
import { HOLD_MS, SESSIONS_DOC, SessionStore } from "../src/admin/sessions";
import {
	harness,
	INITIAL,
	NEW_PASSWORD,
	PAIRING,
	type Harness,
} from "./admin-helpers";

let h: Harness;
afterEach(() => h?.cleanup());

const audit = () => JSON.stringify(h.host.audit.list());
const everything = () =>
	audit() + JSON.stringify(h.logs.list()) + JSON.stringify(h.documents.list());

describe("turning it on (ADR-031 decision 1)", () => {
	it("stays off without an initial password, and when disabled", async () => {
		h = await harness({ env: {} });
		expect(h.host.offReason()).toBe("no-password");
		const r = await h.host.handle(h.ctx(), {
			kind: "login",
			username: "admin",
			password: "",
		});
		expect(r).toMatchObject({ ok: false, status: 401 });
		h.cleanup();
		h = await harness({ config: { admin: { enabled: false } } });
		expect(h.host.offReason()).toBe("disabled");
	});
});

describe("first sign-in (R2, R3)", () => {
	it("allows only a password change until the initial password is replaced", async () => {
		h = await harness();
		expect(h.host.offReason()).toBeNull();
		const login = await h.host.handle(h.ctx(), {
			kind: "login",
			username: "admin",
			password: INITIAL,
		});
		expect(login).toMatchObject({
			ok: true,
			result: { mustChangePassword: true },
		});
		const s = (login as { setSession: string }).setSession;
		expect(await h.op(s, "overview.read")).toMatchObject({
			ok: false,
			status: 403,
			code: "password-change-required",
		});
		const weak = await h.host.handle(h.ctx({ sessionId: s }), {
			kind: "password",
			current: INITIAL,
			next: "short",
		});
		expect(weak).toMatchObject({ ok: false, code: "weak-password" });
		const same = await h.host.handle(h.ctx({ sessionId: s }), {
			kind: "password",
			current: INITIAL,
			next: INITIAL,
		});
		expect(same).toMatchObject({ ok: false, code: "weak-password" });
		const asName = await h.host.handle(h.ctx({ sessionId: s }), {
			kind: "password",
			current: INITIAL,
			next: "admin",
		});
		expect(asName).toMatchObject({ ok: false });
		const other = await h.signIn();
		const changed = await h.host.handle(h.ctx({ sessionId: s }), {
			kind: "password",
			current: INITIAL,
			next: NEW_PASSWORD,
		});
		expect(changed).toMatchObject({ ok: true, result: { signedOut: 1 } });
		expect(await h.op(s, "overview.read")).toMatchObject({ ok: true });
		// Every other session is signed out.
		expect(await h.op(other, "overview.read")).toMatchObject({ status: 401 });
		// The initial password no longer works; the new one does.
		await expect(h.signIn(INITIAL)).rejects.toThrow();
		await h.signIn(NEW_PASSWORD);
		// Only a hash is stored, never the password.
		expect(everything()).not.toContain(NEW_PASSWORD);
		expect(everything()).not.toContain(INITIAL);
		// The Overview recommends removing the variable.
		const ov = await h.op(s, "overview.read");
		expect((ov as { result: { notes: string[] } }).result.notes).toContain(
			"initial-password-set",
		);
	});

	it("checks the username in constant time and refuses a wrong one", async () => {
		h = await harness();
		const r = await h.host.handle(h.ctx(), {
			kind: "login",
			username: "root",
			password: INITIAL,
		});
		expect(r).toMatchObject({ ok: false, code: "wrong-credentials" });
		expect(audit()).toContain("root");
		expect(audit()).not.toContain(INITIAL);
	});

	it("SKYHOLD_RESET_ADMIN returns to the first-sign-in state", async () => {
		h = await harness();
		await h.ready();
		h.host.account.reset();
		const login = await h.host.handle(h.ctx(), {
			kind: "login",
			username: "admin",
			password: INITIAL,
		});
		expect(login).toMatchObject({ result: { mustChangePassword: true } });
	});
});

describe("sign-in backoff", () => {
	it("waits after 5 failures from one address, doubling, and not for others", async () => {
		h = await harness();
		const wrong = (address = "192.168.1.10") =>
			h.host.handle(h.ctx({ address }), {
				kind: "login",
				username: "admin",
				password: "nope",
			});
		for (let i = 0; i < 5; i++)
			expect(await wrong()).toMatchObject({ status: 401 });
		expect(await wrong()).toMatchObject({
			status: 429,
			retryAfterMs: 30_000,
		});
		expect(await wrong("192.168.1.11")).toMatchObject({ status: 401 });
		h.clock.t += 30_000;
		expect(await wrong()).toMatchObject({ status: 401 });
		expect(await wrong()).toMatchObject({ status: 429, retryAfterMs: 60_000 });
		// A correct password still waits.
		const r = await h.host.handle(h.ctx(), {
			kind: "login",
			username: "admin",
			password: INITIAL,
		});
		expect(r).toMatchObject({ status: 429 });
	});

	it("makes every sign-in wait after 20 failures in an hour", async () => {
		h = await harness();
		for (let i = 0; i < 20; i++)
			await h.host.handle(h.ctx({ address: `10.0.0.${i}` }), {
				kind: "login",
				username: "admin",
				password: "nope",
			});
		const r = await h.host.handle(h.ctx({ address: "10.0.1.1" }), {
			kind: "login",
			username: "admin",
			password: INITIAL,
		});
		expect(r).toMatchObject({ status: 429 });
	});
});

describe("sessions", () => {
	it("expire after the idle time and after 12 hours", async () => {
		h = await harness();
		const s = await h.ready();
		h.clock.t += 29 * 60_000;
		expect(await h.op(s, "settings.read")).toMatchObject({ ok: true });
		h.clock.t += 31 * 60_000;
		expect(await h.op(s, "settings.read")).toMatchObject({
			status: 401,
			clearSession: true,
		});
		const s2 = await h.signIn(NEW_PASSWORD);
		for (let i = 0; i < 25; i++) {
			h.clock.t += 29 * 60_000;
			await h.op(s2, "settings.read");
		}
		expect(await h.op(s2, "settings.read")).toMatchObject({ status: 401 });
	});

	it("lists sessions without their ids and revokes by handle", async () => {
		h = await harness();
		const s = await h.ready();
		const other = await h.signIn(NEW_PASSWORD);
		const list = (await h.op(s, "sessions.list")) as {
			result: Array<{ handle: string; current: boolean }>;
		};
		expect(JSON.stringify(list.result)).not.toContain(s);
		const handle = list.result.find((x) => !x.current)!.handle;
		await h.op(s, "sessions.revoke", { handle });
		expect(await h.op(other, "settings.read")).toMatchObject({ status: 401 });
		expect(await h.op(s, "settings.read")).toMatchObject({ ok: true });
	});

	it("survive an update's restart once, without their password window or their tokens on disk", async () => {
		h = await harness();
		const s = await h.ready();
		const other = await h.signIn(NEW_PASSWORD);
		const next = () =>
			new SessionStore(30 * 60_000, () => h.clock.t, h.documents);
		h.host.sessions.hold();
		expect(everything()).not.toContain(s);
		const held = h.documents.read(SESSIONS_DOC)?.value;
		expect(JSON.stringify(held)).not.toContain(s);
		// Signed out while the restart is awaited: still signed out after it.
		await h.host.handle(h.ctx({ sessionId: other }), { kind: "logout" });
		h.clock.t += 2 * 60_000;
		const after = next();
		const session = after.use(s)!;
		expect(session).toMatchObject({ address: "192.168.1.10" });
		expect(after.reauthValid(session)).toBe(false);
		expect(after.use(other)).toBeNull();
		// An ordinary restart afterwards signs everyone out.
		expect(next().use(s)).toBeNull();
	});

	it("are not kept when no restart came, too late, or on the initial password", async () => {
		h = await harness();
		const s = await h.ready();
		const next = () =>
			new SessionStore(120 * 60_000, () => h.clock.t, h.documents);
		h.host.sessions.hold()();
		expect(next().use(s)).toBeNull();
		h.host.sessions.hold();
		h.clock.t += HOLD_MS;
		expect(next().use(s)).toBeNull();
		h.cleanup();
		h = await harness();
		const initial = await h.signIn();
		h.host.sessions.hold();
		expect(next().use(initial)).toBeNull();
	});

	it("signs out", async () => {
		h = await harness();
		const s = await h.ready();
		expect(
			await h.host.handle(h.ctx({ sessionId: s }), { kind: "logout" }),
		).toMatchObject({ ok: true, clearSession: true });
		expect(await h.op(s, "settings.read")).toMatchObject({ status: 401 });
	});
});

describe("re-auth", () => {
	it("is needed for marked operations after 5 minutes", async () => {
		h = await harness();
		const s = await h.ready();
		// The password change counts as entering the password.
		expect(await h.op(s, "pin.set", { pin: "1234" })).toMatchObject({
			ok: true,
		});
		h.clock.t += 5 * 60_000 + 1;
		expect(await h.op(s, "pin.set", { pin: "1234" })).toMatchObject({
			status: 403,
			code: "reauth-required",
			// The console words it from its own locale file (ADR-043).
			details: { says: { key: "api.reauth" } },
		});
		const wrong = await h.host.handle(h.ctx({ sessionId: s }), {
			kind: "reauth",
			password: "wrong",
		});
		expect(wrong).toMatchObject({ ok: false, code: "wrong-password" });
		await h.host.handle(h.ctx({ sessionId: s }), {
			kind: "reauth",
			password: NEW_PASSWORD,
		});
		expect(await h.op(s, "pin.remove")).toMatchObject({ ok: true });
		expect(h.calls).toEqual(["pin.set:4", "pin.reset"]);
	});
});

describe("dispatcher", () => {
	it("refuses unknown operations and invalid arguments, with audit records", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "timer.start", {})).toMatchObject({
			status: 404,
			code: "unknown-operation",
		});
		expect(await h.op(s, "pin.set", { pin: "12" })).toMatchObject({
			status: 400,
			code: "invalid-args",
		});
		expect(await h.op(s, "pin.set", { pin: "1234", extra: 1 })).toMatchObject({
			code: "invalid-args",
		});
		const records = h.host.audit.list();
		expect(records.map((r) => [r.op, r.outcome])).toEqual(
			expect.arrayContaining([
				["timer.start", "refused"],
				["pin.set", "refused"],
			]),
		);
	});

	it("keeps every admin operation out of the command registry", async () => {
		h = await harness();
		const core = createCore();
		const commands = Object.keys(core.commands.exposureTable());
		expect(commands.length).toBeGreaterThan(20);
		// The design names two operations after their panel counterparts; they are a separate
		// namespace (the dispatcher's own map), and calling the command never reaches them.
		const overlap = h.host
			.operationNames()
			.filter((op) => core.commands.has(op));
		expect(overlap).toEqual(["pin.set", "settings.update"]);
		const r = await core.invoke(
			"pin.set",
			{ pin: "1234" },
			{ channel: "mqtt", source: "mqtt:x" },
		);
		expect(r.status).toBe("rejected");
		expect(h.calls).toEqual([]);
		expect(h.host.operationNames()).toEqual(
			expect.arrayContaining([
				"account.changeUsername",
				"config.update",
				"credentials.set",
				"pin.set",
				"plugins.restart",
				"system.restart",
				"logs.export",
				"storage.compactDatabase",
			]),
		);
	});

	it("answers not-available for helper operations that do not exist yet", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "updates.install")).toMatchObject({
			status: 501,
			code: "not-available",
		});
		expect(await h.op(s, "system.reboot")).toMatchObject({ status: 501 });
	});

	it("says why the helper refused an update, instead of a server error", async () => {
		h = await harness();
		h.services.system.installUpdate = async () => {
			throw new HelperCallError(
				"verify-mismatch",
				"The package does not match its signed checksum",
			);
		};
		const s = await h.ready();
		expect(await h.op(s, "updates.install")).toMatchObject({
			status: 400,
			code: "verify-mismatch",
		});
	});
});

describe("sound level adjustment (ADR-036)", () => {
	it("offers it for plugins that play on the hub, and says when a level is not applied", async () => {
		h = await harness();
		const s = await h.ready();
		const r = (await h.op(s, "config.read")) as {
			result: { plays: string[]; soundControl: Record<string, string> };
		};
		expect(r.result.plays).toEqual(["jellyfin"]);
		expect(r.result.soundControl).toEqual({ jf: "muted" });
	});

	it("saves a level from 25 to 200 and refuses others", async () => {
		const config = (level: number): HostConfig => ({
			plugins: [{ instanceId: "jf", plugin: "jellyfin", level }],
		});
		h = await harness({ config: config(100) });
		const s = await h.ready();
		const read = (await h.op(s, "config.read")) as {
			result: { revision: string };
		};
		expect(
			await h.op(s, "config.update", {
				revision: read.result.revision,
				config: config(300),
			}),
		).toMatchObject({ ok: false, code: "invalid-config" });
		expect(
			await h.op(s, "config.update", {
				revision: read.result.revision,
				config: config(160),
			}),
		).toMatchObject({ ok: true });
	});
});

describe("grants from the manifest's requests (ADR-035)", () => {
	const ha = (grants: string[]): HostConfig => ({
		plugins: [{ instanceId: "ha", plugin: "home-assistant", grants }],
	});

	it("offers each plugin's requested core commands", async () => {
		h = await harness({ config: ha([]) });
		const s = await h.ready();
		const r = (await h.op(s, "config.read")) as {
			result: { requests: Record<string, string[]> };
		};
		expect(r.result.requests).toEqual({
			"home-assistant": ["notify.raise", "timers.start"],
			seneschal: ["widget.open"],
		});
	});

	it("refuses a grant the plugin does not request, and saves one it does", async () => {
		h = await harness({ config: ha([]) });
		const s = await h.ready();
		const read = (await h.op(s, "config.read")) as {
			result: { revision: string };
		};
		const refused = await h.op(s, "config.update", {
			revision: read.result.revision,
			config: ha(["notify.raise", "wipe.start"]),
		});
		expect(refused).toMatchObject({
			ok: false,
			code: "invalid-config",
			details: {
				problems: [
					"ha: home-assistant does not request wipe.start (it requests notify.raise and timers.start)",
				],
			},
		});
		const saved = await h.op(s, "config.update", {
			revision: read.result.revision,
			config: ha(["notify.raise"]),
		});
		expect(saved).toMatchObject({ ok: true });
	});
});

describe("settings checked against the plugin's schema (ADR-035)", () => {
	const mealie = (settings: Record<string, unknown>): HostConfig => ({
		plugins: [{ instanceId: "recipes", plugin: "mealie", settings }],
	});

	it("sends each plugin's schema and its URL settings for the form", async () => {
		h = await harness({ config: mealie({ url: "http://m.test" }) });
		const s = await h.ready();
		const r = (await h.op(s, "config.read")) as {
			result: {
				settingsSchemas: Record<string, { properties: object }>;
				urlSettings: Record<string, string[]>;
			};
		};
		expect(Object.keys(r.result.settingsSchemas)).toEqual(["mealie"]);
		expect(
			(r.result as unknown as { network: Record<string, unknown> }).network,
		).toEqual({ recipes: { hosts: ["m.test"] } });
		expect(r.result.urlSettings["home-assistant"]).toEqual(["url"]);
	});

	it("refuses settings the schema does not accept, and saves ones it does", async () => {
		h = await harness({ config: mealie({}) });
		const s = await h.ready();
		const read = (await h.op(s, "config.read")) as {
			result: { revision: string };
		};
		const refused = await h.op(s, "config.update", {
			revision: read.result.revision,
			config: mealie({ refreshMinutes: 0, colour: "red" }),
		});
		expect(refused).toMatchObject({
			ok: false,
			code: "invalid-config",
			details: {
				problems: [
					"recipes: settings.refreshMinutes must be at least 1",
					"recipes: settings.colour is not a known setting",
				],
			},
		});
		expect(
			await h.op(s, "config.update", {
				revision: read.result.revision,
				config: mealie({ url: "http://m.test", refreshMinutes: 30 }),
			}),
		).toMatchObject({ ok: true });
	});
});

describe("keys saved with the configuration", () => {
	const mealie = (instanceId = "recipes"): HostConfig => ({
		plugins: [{ instanceId, plugin: "mealie", settings: {} }],
	});
	const revisionOf = async (s: string) =>
		(
			(await h.op(s, "config.read")) as unknown as {
				result: { revision: string };
			}
		).result.revision;

	it("stores keys only in the credential store, after the file, and never in it", async () => {
		h = await harness({ config: mealie() });
		const s = await h.ready();
		const r = await h.op(s, "config.update", {
			revision: await revisionOf(s),
			config: mealie(),
			credentials: { recipes: { token: "secret-key" } },
		});
		expect(r).toMatchObject({ ok: true, result: { keys: ["recipes/token"] } });
		expect(h.services.credentials?.scope("plugin:recipes")).toEqual({
			token: "secret-key",
		});
		expect(readFileSync(`${h.dir}/config.jsonc`, "utf8")).not.toContain(
			"secret-key",
		);
		expect(JSON.stringify(h.logs.list?.() ?? [])).not.toContain("secret-key");
		await h.op(s, "config.update", {
			revision: await revisionOf(s),
			config: mealie(),
			credentials: { recipes: { token: null } },
		});
		expect(h.services.credentials?.scope("plugin:recipes")).toEqual({});
	});

	it("restarts an instance whose keys changed though its entry did not", async () => {
		h = await harness({ config: mealie() });
		const s = await h.ready();
		await h.op(s, "config.update", {
			revision: await revisionOf(s),
			config: mealie(),
			credentials: { recipes: { token: "new-key" } },
		});
		expect(h.calls).toContain("apply-instance:recipes");
		h.calls.length = 0;
		// No key and no change: nothing restarts.
		await h.op(s, "config.update", {
			revision: await revisionOf(s),
			config: mealie(),
		});
		expect(h.calls).not.toContain("apply-instance:recipes");
	});

	it("saves a new instance and its keys together", async () => {
		h = await harness({ config: { plugins: [] } });
		const s = await h.ready();
		expect(
			await h.op(s, "config.update", {
				revision: await revisionOf(s),
				config: mealie("kitchen"),
				credentials: { kitchen: { token: "k" } },
			}),
		).toMatchObject({ ok: true });
		expect(h.services.credentials?.scope("plugin:kitchen")).toEqual({
			token: "k",
		});
	});

	it("refuses keys for an instance the configuration will not have, storing nothing", async () => {
		h = await harness({ config: mealie() });
		const s = await h.ready();
		const before = readFileSync(`${h.dir}/config.jsonc`, "utf8");
		expect(
			await h.op(s, "config.update", {
				revision: await revisionOf(s),
				config: mealie(),
				credentials: { elsewhere: { token: "k" } },
			}),
		).toMatchObject({
			ok: false,
			code: "invalid-config",
			details: {
				problems: ["elsewhere: no such plugin instance for its key token"],
			},
		});
		expect(h.services.credentials?.scope("plugin:elsewhere")).toEqual({});
		expect(readFileSync(`${h.dir}/config.jsonc`, "utf8")).toBe(before);
	});

	it("asks for the password again when a key changes, as credentials.set does", async () => {
		h = await harness({ config: mealie() });
		const s = await h.ready();
		h.clock.t += 5 * 60_000 + 1;
		// A settings change alone needs none.
		expect(
			await h.op(s, "config.update", {
				revision: await revisionOf(s),
				config: {
					plugins: [
						{
							instanceId: "recipes",
							plugin: "mealie",
							settings: { refreshMinutes: 30 },
						},
					],
				},
			}),
		).toMatchObject({ ok: true });
		expect(
			await h.op(s, "config.update", {
				revision: await revisionOf(s),
				config: mealie(),
				credentials: { recipes: { token: "k" } },
			}),
		).toMatchObject({ status: 403, code: "reauth-required" });
	});

	it("tests an unsaved instance with only the keys typed, never ones left under its id", async () => {
		h = await harness({ config: { plugins: [] } });
		const s = await h.ready();
		await h.op(s, "credentials.set", {
			scope: "plugin:kitchen",
			name: "token",
			value: "left-behind",
		});
		await h.op(s, "config.testConnection", {
			instanceId: "kitchen",
			plugin: "mealie",
			settings: { url: "http://kitchen.test" },
			credentials: {},
		});
		expect(h.calls.at(-1)).toBe(
			`probe:mealie:${JSON.stringify({ url: "http://kitchen.test" })}:`,
		);
		expect(
			await h.op(s, "config.testConnection", {
				instanceId: "kitchen",
				plugin: "not-bundled",
			}),
		).toMatchObject({ status: 404 });
	});
});

describe("connections matched to their keys (ADR-031)", () => {
	const RAIL = "https://api1.raildata.org.uk/1010-live-departure-board/LDBWS";
	const transit = (railBoardUrl?: string): HostConfig => ({
		plugins: [
			{
				instanceId: "transit",
				plugin: "uk-transit",
				settings: railBoardUrl ? { railBoardUrl } : {},
			},
		],
	});

	it("lists each plugin's connections beside its key names", async () => {
		h = await harness({ config: transit() });
		const s = await h.ready();
		const r = (await h.op(s, "credentials.status")) as {
			result: { connections: Record<string, Array<{ id: string }>> };
		};
		expect(r.result.connections["uk-transit"]!.map((c) => c.id)).toEqual([
			"rail-board",
			"tfl",
		]);
	});

	it("refuses a connection URL with another origin before saving or testing it", async () => {
		h = await harness({ config: transit() });
		const s = await h.ready();
		const read = (await h.op(s, "config.read")) as {
			result: { revision: string };
		};
		const saved = await h.op(s, "config.update", {
			revision: read.result.revision,
			config: transit("https://elsewhere.example/LDBWS"),
		});
		expect(saved).toMatchObject({ ok: false, code: "invalid-config" });
		expect(JSON.stringify(saved)).toContain("railBoardUrl");
		expect(
			await h.op(s, "config.testConnection", {
				instanceId: "transit",
				settings: { railBoardUrl: "https://user:pw@api1.raildata.org.uk/x" },
				credentials: { railKey: "k" },
			}),
		).toMatchObject({ result: { ok: false, code: "invalid" } });
		expect(h.calls.some((c) => c.startsWith("probe:"))).toBe(false);

		// The declared origin is saved, and tested with the typed values.
		expect(
			await h.op(s, "config.update", {
				revision: read.result.revision,
				config: transit(RAIL),
			}),
		).toMatchObject({ ok: true });
		expect(
			await h.op(s, "config.testConnection", {
				instanceId: "transit",
				settings: { railBoardUrl: `${RAIL}/v2` },
				credentials: { railKey: "k" },
			}),
		).toMatchObject({ result: { ok: false, connections: [{}, {}] } });
		expect(h.calls).toContain(
			`probe:uk-transit:${JSON.stringify({ railBoardUrl: `${RAIL}/v2` })}:railKey`,
		);
	});

	it("tests one connection alone: only its URL and key are sent, and only its result returned", async () => {
		h = await harness({ config: transit(RAIL) });
		const s = await h.ready();
		await h.op(s, "credentials.set", {
			scope: "plugin:transit",
			name: "tflKey",
			value: "saved-tfl",
		});
		expect(
			await h.op(s, "config.testConnection", {
				instanceId: "transit",
				connection: "rail-board",
				credentials: { railKey: "typed" },
			}),
		).toMatchObject({
			result: { ok: true, connections: [{ id: "rail-board", ok: true }] },
		});
		expect(h.calls.at(-1)).toBe(
			`probe:uk-transit:${JSON.stringify({ railBoardUrl: RAIL })}:railKey`,
		);
		// The other connections' URLs are left out, and the saved TfL key is sent alone.
		expect(
			await h.op(s, "config.testConnection", {
				instanceId: "transit",
				connection: "tfl",
			}),
		).toMatchObject({
			result: {
				ok: false,
				message: "TfL refused",
				connections: [{ id: "tfl", ok: false }],
			},
		});
		expect(h.calls.at(-1)).toBe("probe:uk-transit:{}:tflKey");
		// A connection with no key is not tested.
		expect(
			await h.op(s, "config.testConnection", {
				instanceId: "transit",
				connection: "rail-board",
			}),
		).toMatchObject({
			result: {
				ok: false,
				message: "Live Departure Board was not tested: no key is set",
			},
		});
		expect(
			await h.op(s, "config.testConnection", {
				instanceId: "transit",
				connection: "nope",
			}),
		).toMatchObject({ ok: false, code: "invalid-args" });
	});
});

describe("settings choices (plugins.lookup, ADR-031)", () => {
	it("asks the plugin with the saved settings and keys", async () => {
		h = await harness({
			config: {
				plugins: [
					{ instanceId: "transit", plugin: "uk-transit", settings: {} },
				],
			},
		});
		const s = await h.ready();
		await h.op(s, "credentials.set", {
			scope: "plugin:transit",
			name: "stationsKey",
			value: "saved",
		});
		expect(
			await h.op(s, "plugins.lookup", {
				instanceId: "transit",
				kind: "stations",
				query: "  croy ",
			}),
		).toMatchObject({
			result: { ok: true, items: [{ id: "nr:ECR" }] },
		});
		expect(h.calls).toContain(
			"lookup:uk-transit:transit:stations:croy:stationsKey",
		);
		expect(JSON.stringify(h.host.audit.list())).not.toContain("plugins.lookup");
		expect(
			await h.op(s, "plugins.lookup", { instanceId: "nope", kind: "stations" }),
		).toMatchObject({ ok: false, status: 404 });
		expect(
			await h.op(s, "plugins.lookup", {
				instanceId: "transit",
				kind: "Bad Kind",
			}),
		).toMatchObject({ ok: false, code: "invalid-args" });
	});
});

describe("credentials (write-only)", () => {
	it("sets and clears a credential, restarts the instance, and never echoes the value", async () => {
		h = await harness();
		const s = await h.ready();
		const before = (await h.op(s, "credentials.status")) as {
			result: { credentials: Array<Record<string, unknown>> };
		};
		expect(before.result.credentials).toEqual([
			{
				scope: "hub:updates",
				name: "token",
				variable: "SKYHOLD_UPDATES_TOKEN",
				source: "missing",
				updatedAt: null,
			},
			{
				scope: "plugin:ha",
				name: "token",
				variable: "HA_TOKEN",
				source: "env",
				updatedAt: null,
			},
		]);
		// The key names each plugin reads, for the admin remote to suggest: also of one that has no
		// instance, since the first needs them before it is saved.
		expect(
			(before.result as unknown as { names: Record<string, string[]> }).names,
		).toEqual({
			"home-assistant": ["token"],
			jellyfin: ["accessToken", "token"],
			mealie: ["token"],
			seneschal: ["token"],
			"uk-transit": ["railKey", "tflKey"],
		});
		// What each plugin adds, where its key comes from and its pairing codes, for its card.
		expect((before.result as unknown as { about: unknown }).about).toEqual({
			"home-assistant": {
				purpose: "Home Assistant on the hub",
				help: { text: "Create a token", url: "https://ha.test/docs" },
			},
			seneschal: { pairing: PAIRING },
		});
		const r = await h.op(s, "credentials.set", {
			scope: "plugin:ha",
			name: "token",
			value: "very-secret-value",
		});
		expect(r).toMatchObject({ ok: true });
		expect(JSON.stringify(r)).not.toContain("very-secret-value");
		expect(h.calls).toContain("reload:ha");
		const after = (await h.op(s, "credentials.status")) as {
			result: { credentials: Array<Record<string, unknown>> };
		};
		expect(after.result.credentials[1]).toMatchObject({ source: "store" });
		expect(JSON.stringify(after)).not.toContain("very-secret-value");
		expect(everything()).not.toContain("very-secret-value");
		expect(audit()).toContain("plugin:ha/token");
		expect(
			await h.op(s, "credentials.clear", { scope: "plugin:ha", name: "token" }),
		).toMatchObject({ ok: true, result: { cleared: true } });
	});
});

describe("configuration (R5)", () => {
	const read = async (s: string) =>
		(
			(await h.op(s, "config.read")) as {
				result: { revision: string; config: Record<string, unknown> };
			}
		).result;

	it("shows a service URL from the environment, never another variable's value", async () => {
		h = await harness({
			env: {
				SKYHOLD_ADMIN_PASSWORD: INITIAL,
				HA_URL: "http://ha.example.lan:8123",
				HA_TOKEN: "env-token",
			},
		});
		const s = await h.ready();
		const r = (await h.op(s, "config.read")) as {
			result: {
				env: Record<string, boolean>;
				envUrls: Record<string, string>;
				plugins: string[];
				defaults: Record<string, unknown>;
				voice: string[];
			};
		};
		expect(r.result.env).toEqual({ HA_URL: true });
		expect(r.result.plugins).toEqual([
			"home-assistant",
			"jellyfin",
			"mealie",
			"seneschal",
			"uk-transit",
		]);
		// Which act for whoever they hear, for the page to say so.
		expect(r.result.voice).toEqual(["seneschal"]);
		// A new instance's starting settings, for the plugins that declare them.
		expect(r.result.defaults).toEqual({
			"home-assistant": { calendarDays: 62 },
		});
		expect(r.result.envUrls).toEqual({ HA_URL: "http://ha.example.lan:8123" });
		expect(JSON.stringify(r)).not.toContain("env-token");
	});

	it("saves a valid change atomically, keeps history, and applies it", async () => {
		h = await harness();
		const s = await h.ready();
		const { revision, config } = await read(s);
		const next = {
			...config,
			plugins: [
				{
					...(config.plugins as object[])[0],
					settings: { weather: "weather.home" },
				},
			],
		};
		const r = await h.op(s, "config.update", { revision, config: next });
		expect(r).toMatchObject({
			ok: true,
			result: { changed: ["plugins.ha.settings.weather"] },
		});
		expect(h.calls).toContain("apply:plugins.ha.settings.weather");
		const file = readFileSync(`${h.dir}/config.jsonc`, "utf8");
		expect(file).toContain("Managed by Skyhold");
		expect(file).toContain("weather.home");
		const history = (await h.op(s, "config.history")) as { result: unknown[] };
		expect(history.result.length).toBeGreaterThanOrEqual(1);
		expect(audit()).toContain("plugins.ha.settings.weather");
	});

	it("takes a Wi-Fi network, never its password or an overlong name", async () => {
		h = await harness();
		const s = await h.ready();
		const { revision, config } = await read(s);
		for (const wifi of [
			{ ssid: "Home", password: "correct horse" },
			{ ssid: "ü".repeat(17) },
			{ ssid: "" },
		])
			expect(
				await h.op(s, "config.update", {
					revision,
					config: { ...config, wifi },
				}),
			).toMatchObject({ ok: false, code: "invalid-config" });
		expect(
			await h.op(s, "config.update", {
				revision,
				config: { ...config, wifi: { ssid: "Home", security: "wpa" } },
			}),
		).toMatchObject({ ok: true });
		expect(
			await h.op(s, "credentials.set", {
				scope: "hub:wifi",
				name: "password",
				value: "correct horse",
			}),
		).toMatchObject({ ok: true, result: { applied: "Wi-Fi code" } });
		expect(everything()).not.toContain("correct horse");
	});

	it("keeps comments when the raw text is saved", async () => {
		h = await harness();
		const s = await h.ready();
		const { revision } = await read(s);
		const text = '// my note\n{ "instanceId": "kitchen", }\n';
		expect(await h.op(s, "config.update", { revision, text })).toMatchObject({
			ok: true,
		});
		expect(readFileSync(`${h.dir}/config.jsonc`, "utf8")).toBe(text);
	});

	it("refuses invalid files, secrets and stale revisions without writing", async () => {
		h = await harness();
		const s = await h.ready();
		const { revision, config } = await read(s);
		const before = readFileSync(`${h.dir}/config.jsonc`, "utf8");
		expect(
			await h.op(s, "config.update", { revision, text: "{ not json" }),
		).toMatchObject({ code: "invalid-config" });
		const secret = await h.op(s, "config.update", {
			revision,
			config: {
				plugins: [
					{
						instanceId: "ha",
						plugin: "home-assistant",
						settings: { token: "abc123secret" },
					},
				],
			},
		});
		expect(secret).toMatchObject({ code: "invalid-config" });
		expect(JSON.stringify(secret)).toContain("Credentials page");
		expect(JSON.stringify(secret)).not.toContain("abc123secret");
		const asValue = await h.op(s, "config.update", {
			revision,
			config: {
				plugins: [
					{
						instanceId: "ha",
						plugin: "home-assistant",
						credentialsFromEnv: { token: "eyJhbGciOi.secret" },
					},
				],
			},
		});
		expect(asValue).toMatchObject({ code: "invalid-config" });
		expect(readFileSync(`${h.dir}/config.jsonc`, "utf8")).toBe(before);
		expect(
			await h.op(s, "config.update", {
				revision: "0".repeat(64),
				config,
			}),
		).toMatchObject({ status: 409, code: "config-conflict" });
	});

	it("needs re-auth for admin, mqtt and grant changes", async () => {
		h = await harness();
		const s = await h.ready();
		h.clock.t += 6 * 60_000;
		const { revision, config } = await read(s);
		expect(
			await h.op(s, "config.update", {
				revision,
				config: { ...config, mqtt: { url: "mqtt://broker" } },
			}),
		).toMatchObject({ code: "reauth-required" });
		expect(
			await h.op(s, "config.update", {
				revision,
				config: { ...config, instanceId: "kitchen" },
			}),
		).toMatchObject({ ok: true });
	});

	it("refuses an admin change that would lock out this browser", async () => {
		h = await harness();
		const s = await h.ready();
		const { revision, config } = await read(s);
		const r = await h.op(s, "config.update", {
			revision,
			config: { ...config, admin: { allowFrom: ["10.9.0.0/16"] } },
		});
		expect(r).toMatchObject({ status: 409, code: "lockout" });
		const pub = await h.op(s, "config.update", {
			revision,
			config: { ...config, admin: { allowFrom: ["8.8.8.0/24"] } },
		});
		expect(pub).toMatchObject({ code: "invalid-config" });
		const off = await h.op(s, "config.update", {
			revision,
			config: { ...config, admin: { enabled: false } },
		});
		expect(off).toMatchObject({ code: "lockout" });
	});

	it("restores an earlier version", async () => {
		h = await harness();
		const s = await h.ready();
		const first = await read(s);
		await h.op(s, "config.update", {
			revision: first.revision,
			config: { ...first.config, instanceId: "kitchen" },
		});
		const history = (
			(await h.op(s, "config.history")) as { result: Array<{ name: string }> }
		).result;
		const now = await read(s);
		const r = await h.op(s, "config.restore", {
			name: history[0]!.name,
			revision: now.revision,
		});
		expect(r).toMatchObject({ ok: true });
		expect((await read(s)).config.instanceId).toBeUndefined();
	});

	it("changes the username in config.jsonc and signs out other sessions", async () => {
		h = await harness();
		const s = await h.ready();
		const other = await h.signIn(NEW_PASSWORD);
		expect(
			await h.op(s, "account.changeUsername", { username: "sam" }),
		).toMatchObject({ ok: true });
		expect(readFileSync(`${h.dir}/config.jsonc`, "utf8")).toContain('"sam"');
		expect(await h.op(other, "settings.read")).toMatchObject({ status: 401 });
		const login = await h.host.handle(h.ctx(), {
			kind: "login",
			username: "sam",
			password: NEW_PASSWORD,
		});
		expect(login).toMatchObject({ ok: true });
	});

	it("renders managed files that parse back", () => {
		const text = ConfigFile.render({ instanceId: "x" });
		expect(text.startsWith("//")).toBe(true);
	});
});

describe("settings and observing", () => {
	it("updates display settings without the PIN, validated by the same schema", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "settings.update", { theme: "dark" })).toMatchObject({
			ok: true,
			result: { theme: "dark" },
		});
		expect(await h.op(s, "settings.update", { theme: "purple" })).toMatchObject(
			{ code: "invalid-args" },
		);
	});

	it("shows the operating system's updates and whether a reboot is needed", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "osUpdates.read")).toMatchObject({
			ok: true,
			result: {
				pending: { security: 1 },
				reboot: { required: true, reasons: ["kernel"] },
				// Rebooting needs the skyhold-system helper, which this hub has not.
				canReboot: false,
			},
		});
		expect(audit()).not.toContain("osUpdates.read");
	});

	it("lists the sound outputs and chooses one (design 4.5)", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "audio.read")).toMatchObject({
			ok: true,
			result: { chosen: null, sinks: [{ id: "hdmi" }, { id: "jack" }] },
		});
		expect(await h.op(s, "audio.select", { id: "jack" })).toMatchObject({
			ok: true,
			result: { chosen: "jack" },
		});
		expect(h.calls).toContain("audio:jack");
		expect(await h.op(s, "audio.select", { id: "usb" })).toMatchObject({
			code: "unknown-output",
		});
		expect(await h.op(s, "audio.select", { id: null })).toMatchObject({
			ok: true,
			result: { chosen: null },
		});
	});

	it("sets up apps and their sources, and unpins an app it removes (ADR-029)", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "widgets.read")).toMatchObject({
			ok: true,
			result: { stored: [], pinned: ["photos"], types: [{ type: "photos" }] },
		});
		const kids = {
			id: "kids-photos",
			type: "photos",
			name: "Kids' photos",
			sources: { photos: { mode: "prefer", instances: ["kids"] } },
		};
		await h.op(s, "settings.update", { pinnedApps: ["photos", "kids-photos"] });
		expect(await h.op(s, "widgets.update", { widgets: [kids] })).toMatchObject({
			ok: true,
			result: { changed: ["kids-photos"] },
		});
		expect(h.calls).toContain("settings:widgets");
		expect(
			await h.op(s, "widgets.update", {
				widgets: [{ ...kids, sources: { photos: { mode: "sideways" } } }],
			}),
		).toMatchObject({ code: "invalid-args" });
		await h.op(s, "widgets.update", { widgets: [] });
		expect(h.calls).toContain("settings:widgets,pinnedApps");
		expect(
			((await h.op(s, "widgets.read")) as { result: { pinned: string[] } })
				.result.pinned,
		).toEqual(["photos"]);
		// A type's own app is removed by hiding it, which also unpins it; added back, it stays out.
		await h.op(s, "widgets.update", {
			widgets: [{ id: "photos", type: "photos", hidden: true }],
		});
		const pinned = async () =>
			((await h.op(s, "widgets.read")) as { result: { pinned: string[] } })
				.result.pinned;
		expect(await pinned()).toEqual([]);
		await h.op(s, "widgets.update", { widgets: [] });
		expect(await pinned()).toEqual([]);
		expect(audit()).toContain("widgets.update");
	});

	it("sets the default layout from the panel's, and back to the packaged one", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "layouts.read")).toMatchObject({
			ok: true,
			result: { layouts: [{ layoutId: "ambient", custom: false }, {}] },
		});
		expect(
			await h.op(s, "layouts.setDefault", { layoutId: "ambient" }),
		).toMatchObject({ ok: true, result: { custom: true } });
		expect(
			await h.op(s, "layouts.resetDefault", { layoutId: "ambient" }),
		).toMatchObject({ ok: true, result: { custom: false } });
		expect(h.calls).toEqual(
			expect.arrayContaining(["layouts.set:ambient", "layouts.reset:ambient"]),
		);
		expect(
			await h.op(s, "layouts.setDefault", { layoutId: "other" }),
		).toMatchObject({ code: "invalid-args" });
		expect(audit()).toContain("layouts.setDefault");
		expect(audit()).toContain("layouts.resetDefault");
		expect(audit()).not.toContain("layouts.read");
	});

	it("shows the panel's mounting, zones and sounds, and fits custom zones", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "panel.read")).toMatchObject({
			ok: true,
			result: {
				mounting: { topEdgeCm: 200, canvasHeightPx: 1920 },
				zones: { adult: { bottomPx: 1350 } },
				dockPx: 184,
				sounds: [{ id: "bell.mp3" }],
			},
		});
		expect(
			await h.op(s, "layouts.fitZones", {
				stretchBottomPx: 400,
				adultBottomPx: 1500,
			}),
		).toMatchObject({ ok: true, result: { changed: 1 } });
		expect(h.calls).toContain("layouts.fit:400,1500");
		expect(
			await h.op(s, "layouts.fitZones", {
				stretchBottomPx: -1,
				adultBottomPx: 1,
			}),
		).toMatchObject({ code: "invalid-args" });
		expect(audit()).toContain("layouts.fitZones");
		expect(audit()).not.toContain("panel.read");
	});

	it("lists configured instances that are not running, and why", async () => {
		h = await harness({
			config: {
				plugins: [
					{ instanceId: "ha", plugin: "home-assistant", settings: {} },
					{
						instanceId: "jellyfin",
						plugin: "jellyfin",
						enabled: false,
						settings: {},
					},
				],
			},
		});
		const s = await h.ready();
		const stopped = [
			{ instanceId: "jellyfin", pluginId: "jellyfin", enabled: false },
		];
		expect(await h.op(s, "health.read")).toMatchObject({
			ok: true,
			result: { stopped },
		});
		expect(await h.op(s, "widgets.read")).toMatchObject({
			ok: true,
			result: { stopped },
		});
	});

	it("lists the core's apps and kinds of app from its published state", () => {
		const core = createCore();
		const view = widgetsView(core.state);
		// Published keyed by id; the page needs them in order, as a list.
		expect(view.configured.map((w) => w.id)).toContain("draw");
		expect(view.configured.every((w) => w.isDefault)).toBe(true);
		expect(view.types.map((t) => t.type)).toContain("lists");
		expect(view.types.map((t) => t.type)).not.toContain("clock");
		core.stop();
	});

	it("filters and exports logs", async () => {
		h = await harness();
		const s = await h.ready();
		h.logs.logger("plugins.ha").warn("Connection lost");
		h.logs.logger("core").info("Fine");
		const r = (await h.op(s, "logs.read", {
			level: "warn",
			scope: "plugins",
		})) as {
			result: Array<{ message: string }>;
		};
		expect(r.result.map((e) => e.message)).toEqual(["Connection lost"]);
		const d = await h.op(s, "logs.export", { text: "connection" });
		expect(d).toMatchObject({
			ok: true,
			download: { contentType: "application/x-ndjson" },
		});
	});

	it("streams health and logs to a watcher and stops", async () => {
		h = await harness();
		const s = await h.ready();
		const got: string[] = [];
		const w = h.host.watch(
			h.ctx({ sessionId: s }),
			["health", "logs"],
			(topic) => got.push(topic),
			() => got.push("end"),
		);
		expect("stop" in w).toBe(true);
		h.logs.logger("x").info("hello");
		(w as { stop(): void }).stop();
		h.logs.logger("x").info("after");
		expect(got).toEqual(["health", "logs"]);
		expect(
			h.host.watch(
				h.ctx({}),
				["logs"],
				() => {},
				() => {},
			),
		).toMatchObject({ ok: false, status: 401 });
	});
});

describe("plugin sign-in (ADR-031)", () => {
	const config = {
		plugins: [
			{
				instanceId: "jellyfin",
				plugin: "jellyfin",
				settings: { url: "https://media.example.lan" },
			},
		],
	};
	async function withSignIn() {
		h = await harness({ config });
		const steps: unknown[] = [];
		let approved = false;
		h.services.plugins.signInMethods = (pluginId) =>
			pluginId === "jellyfin" ? ["quick-connect", "password"] : [];
		h.services.plugins.signIn = async (_plugin, _instance, params) => {
			steps.push(params);
			switch (params.action) {
				case "quick-connect":
					return { status: "code", code: "482913", state: "qc-secret-xyz" };
				case "poll":
					return approved
						? {
								status: "done",
								credentials: { accessToken: "token-from-service" },
								account: "Skyhold",
								warnings: ["This user may delete media"],
							}
						: { status: "pending" };
				case "password":
					return params.password === "right-password"
						? { status: "done", credentials: { accessToken: "token-2" } }
						: { status: "failed", code: "auth", message: "Refused" };
				case "sign-out":
					return { status: "signed-out" };
			}
		};
		return { steps, approve: () => (approved = true) };
	}

	it("signs in with Quick Connect, keeping the secret and the token on the hub", async () => {
		const { steps, approve } = await withSignIn();
		const s = await h.ready();
		expect(await h.op(s, "signIn.status")).toMatchObject({
			result: {
				instances: [
					{
						instanceId: "jellyfin",
						methods: ["quick-connect", "password"],
						signedIn: false,
					},
				],
			},
		});
		const started = (await h.op(s, "signIn.start", {
			instanceId: "jellyfin",
			method: "quick-connect",
		})) as { result: { status: string; signInId: string; code: string } };
		expect(started.result).toMatchObject({ status: "code", code: "482913" });
		expect(JSON.stringify(started)).not.toContain("qc-secret-xyz");
		const signInId = started.result.signInId;
		expect(await h.op(s, "signIn.poll", { signInId })).toMatchObject({
			result: { status: "pending" },
		});
		expect(steps.at(-1)).toMatchObject({
			action: "poll",
			state: "qc-secret-xyz",
		});
		approve();
		const done = await h.op(s, "signIn.poll", { signInId });
		expect(done).toMatchObject({
			result: {
				status: "done",
				account: "Skyhold",
				warnings: ["This user may delete media"],
			},
		});
		expect(JSON.stringify(done)).not.toContain("token-from-service");
		expect(h.services.credentials!.scope("plugin:jellyfin")).toEqual({
			accessToken: "token-from-service",
		});
		expect(audit()).toContain("plugin:jellyfin signed in");
		expect(everything()).not.toContain("token-from-service");
		expect(everything()).not.toContain("qc-secret-xyz");
		// The sign-in is finished; polling again finds nothing.
		expect(await h.op(s, "signIn.poll", { signInId })).toMatchObject({
			result: { status: "failed", code: "expired" },
		});
		// Signing out tells the service with the stored token, then forgets it.
		expect(
			await h.op(s, "signIn.signOut", { instanceId: "jellyfin" }),
		).toMatchObject({ ok: true });
		expect(steps.at(-1)).toMatchObject({
			action: "sign-out",
			credentials: { accessToken: "token-from-service" },
		});
		expect(h.services.credentials!.scope("plugin:jellyfin")).toEqual({});
	});

	it("signs in once with a password that is never kept or logged", async () => {
		await withSignIn();
		const s = await h.ready();
		expect(
			await h.op(s, "signIn.start", {
				instanceId: "jellyfin",
				method: "password",
				username: "hub",
				password: "wrong-password",
			}),
		).toMatchObject({ result: { status: "failed", code: "auth" } });
		expect(
			await h.op(s, "signIn.start", {
				instanceId: "jellyfin",
				method: "password",
				username: "hub",
				password: "right-password",
			}),
		).toMatchObject({ result: { status: "done" } });
		expect(h.services.credentials!.scope("plugin:jellyfin")).toEqual({
			accessToken: "token-2",
		});
		expect(everything()).not.toContain("right-password");
		expect(everything()).not.toContain("wrong-password");
		expect(
			await h.op(s, "signIn.start", {
				instanceId: "ha",
				method: "password",
				username: "x",
				password: "y",
			}),
		).toMatchObject({ status: 404 });
	});
});

describe("sign out and clear site data (ADR-014, ADR-031)", () => {
	it("clears a listed web widget instance after re-auth, and is audited", async () => {
		h = await harness();
		const cleared: string[] = [];
		h.services.web = {
			instances: () => [
				{ instanceId: "kids-tv", plugin: "youtube", apps: ["Kids TV"] },
			],
			clearSiteData: async (id) => void cleared.push(id),
		};
		const s = await h.ready();
		expect(await h.op(s, "webData.status")).toMatchObject({
			result: { instances: [{ instanceId: "kids-tv", apps: ["Kids TV"] }] },
		});
		expect(await h.op(s, "webData.clear", { instanceId: "ha" })).toMatchObject({
			status: 404,
			code: "not-found",
		});
		expect(
			await h.op(s, "webData.clear", { instanceId: "kids-tv" }),
		).toMatchObject({ ok: true, result: { cleared: true } });
		expect(cleared).toEqual(["kids-tv"]);
		expect(audit()).toContain("kids-tv signed out and site data cleared");
		// It signs an account out: after 5 minutes the password is asked for again.
		h.clock.t += 5 * 60_000 + 1;
		expect(
			await h.op(s, "webData.clear", { instanceId: "kids-tv" }),
		).toMatchObject({ status: 403, code: "reauth-required" });
		expect(cleared).toEqual(["kids-tv"]);
	});

	it("says it is not available where the hub has no web views", async () => {
		h = await harness();
		const s = await h.ready();
		expect(await h.op(s, "webData.status")).toMatchObject({
			result: { instances: [] },
		});
		expect(
			await h.op(s, "webData.clear", { instanceId: "kids-tv" }),
		).toMatchObject({ code: "not-supported" });
	});
});

describe("experimental plugins", () => {
	const config: HostConfig = {
		plugins: [
			{
				instanceId: "ha",
				plugin: "home-assistant",
				credentialsFromEnv: { token: "HA_TOKEN" },
			},
			{
				instanceId: "jellyfin",
				plugin: "jellyfin",
				credentialsFromEnv: { accessToken: "JELLYFIN_TOKEN" },
				settingsFromEnv: { url: "JELLYFIN_URL" },
			},
		],
	};
	/** Jellyfin is experimental, and hidden while `experimental` is off in the running config. */
	async function withExperimental() {
		h = await harness({
			config,
			env: {
				SKYHOLD_ADMIN_PASSWORD: INITIAL,
				JELLYFIN_URL: "https://media.example.lan",
			},
		});
		const hidden = (id: string) =>
			id === "jellyfin" && h.services.runningConfig().experimental !== true;
		h.services.plugins.hidden = hidden;
		h.services.plugins.bundled = () =>
			["home-assistant", "jellyfin"].filter((id) => !hidden(id));
		h.services.plugins.signInMethods = (id) =>
			id === "jellyfin" ? ["quick-connect", "password"] : [];
		h.services.plugins.signIn = async () => ({ status: "pending" });
		await h.services.credentials!.set("plugin:jellyfin", "accessToken", "t");
		return h.ready();
	}

	it("leaves a hidden plugin and its instances out of everything but the raw text", async () => {
		const s = await withExperimental();
		const read = (await h.op(s, "config.read")) as {
			result: {
				text: string;
				plugins: string[];
				hidden: string[];
				env: Record<string, boolean>;
				envUrls: Record<string, string>;
			};
		};
		expect(read.result.plugins).toEqual(["home-assistant"]);
		expect(read.result.hidden).toEqual(["jellyfin"]);
		expect(read.result.env).toEqual({});
		expect(read.result.envUrls).toEqual({});
		// Kept in the file, so a save from the forms does not drop it.
		expect(read.result.text).toContain('"jellyfin"');
		const creds = JSON.stringify(await h.op(s, "credentials.status"));
		expect(creds).not.toContain("jellyfin");
		expect(await h.op(s, "signIn.status")).toMatchObject({
			result: { instances: [] },
		});
		expect(
			await h.op(s, "signIn.start", {
				instanceId: "jellyfin",
				method: "quick-connect",
			}),
		).toMatchObject({ ok: false, status: 404 });
		expect(
			await h.op(s, "config.testConnection", { instanceId: "jellyfin" }),
		).toMatchObject({ ok: false, status: 404 });
		expect(
			await h.op(s, "plugins.restart", { instanceId: "jellyfin" }),
		).toMatchObject({ ok: false, status: 404 });
	});

	it("shows them once experimental features are on", async () => {
		const s = await withExperimental();
		const r = (await h.op(s, "config.read")) as {
			result: { revision: string };
		};
		expect(
			await h.op(s, "config.update", {
				revision: r.result.revision,
				config: { ...config, experimental: true },
			}),
		).toMatchObject({ ok: true, result: { changed: ["experimental"] } });
		const read = (await h.op(s, "config.read")) as {
			result: { plugins: string[]; hidden: string[] };
		};
		expect(read.result.plugins).toEqual(["home-assistant", "jellyfin"]);
		expect(read.result.hidden).toEqual([]);
		expect(await h.op(s, "signIn.status")).toMatchObject({
			result: { instances: [{ instanceId: "jellyfin", signedIn: true }] },
		});
		expect(JSON.stringify(await h.op(s, "credentials.status"))).toContain(
			"plugin:jellyfin",
		);
	});
});

describe("where updates come from (ADR-026)", () => {
	it("reports the official repository, or the one config.jsonc names", async () => {
		const official = await harness();
		const s = await official.ready();
		const status = (await official.op(s, "updates.status")) as {
			result: { repository: string; defaultRepository: string };
		};
		expect(status.result.repository).toBe(DEFAULT_UPDATE_REPOSITORY);
		expect(status.result.defaultRepository).toBe(DEFAULT_UPDATE_REPOSITORY);
		const fork = await harness({
			config: { updates: { repository: "someone/Skyhold" } },
		});
		const f = await fork.ready();
		expect(await fork.op(f, "updates.status")).toMatchObject({
			result: { repository: "someone/Skyhold" },
		});
	});
});
