import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";

const calls: Array<{ name: string; args: unknown }> = [];
let results: Record<string, unknown> = {};
const failures: Record<string, Error> = {};
const healthListeners: Array<(h: unknown) => void> = [];
const stopEvents = vi.fn();
const download = vi.fn(async (_path: string, _body?: unknown) => {});
const uploadBackup = vi.fn(async (_file: Blob) => results.upload);
vi.mock("../src/api", () => ({
	op: vi.fn(async (name: string, args?: unknown) => {
		calls.push({ name, args });
		const failure = failures[name];
		if (failure) throw failure;
		const r = results[name];
		return typeof r === "function" ? r(args) : structuredClone(r ?? {});
	}),
	auth: { reauth: null, username: "", signedOut: false },
	events: vi.fn((on: { health?: (h: unknown) => void }) => {
		if (on.health) healthListeners.push(on.health);
		return stopEvents;
	}),
	download: (path: string, body?: unknown) => download(path, body),
	uploadBackup: (file: Blob) => uploadBackup(file),
	ApiError: class ApiError extends Error {},
}));

const { default: SystemPage } = await import("../src/pages/SystemPage.vue");
const { default: SecurityPage } = await import("../src/pages/SecurityPage.vue");
const { default: HealthPage } = await import("../src/pages/HealthPage.vue");
const { default: SignInCard } = await import("../src/pages/SignInCard.vue");

const t = i18n.global.t;
const sent = (name: string) =>
	calls.filter((c) => c.name === name).map((c) => c.args);
const button = (w: VueWrapper, text: string) => {
	const b = w.findAll("button").find((x) => x.text() === text);
	if (!b) throw new Error(`No button "${text}"`);
	return b;
};
const open = async <T>(component: T, props: Record<string, unknown> = {}) => {
	const w = mount(component as never, {
		props: props as never,
		global: { plugins: [i18n] },
	}) as VueWrapper;
	await flushPromises();
	return w;
};

beforeEach(() => {
	calls.length = 0;
	results = {};
	for (const k of Object.keys(failures)) delete failures[k];
	healthListeners.length = 0;
	download.mockClear();
	uploadBackup.mockClear();
});

describe("System page", () => {
	beforeEach(() => {
		results["storage.summary"] = {
			dataDir: "/var/lib/skyhold",
			parts: [{ id: "database", bytes: 2048 }],
			freeBytes: 1e9,
		};
		results["backup.status"] = { lastSafetyCopyAt: null };
		results["storage.pruneConfigHistory"] = { removed: 3 };
	});

	it("shows storage by part and restarts or reboots the hub", async () => {
		const w = await open(SystemPage);
		expect(w.text()).toContain("/var/lib/skyhold");
		expect(w.text()).toContain(t("system.parts.database"));
		await button(w, t("system.restart")).trigger("click");
		await flushPromises();
		expect(w.get('[role="status"]').text()).toBe(t("system.restarting"));
		await button(w, t("system.reboot")).trigger("click");
		await flushPromises();
		expect(sent("system.reboot")).toHaveLength(1);
	});

	it("refuses a backup whose passphrases differ, and downloads one that matches", async () => {
		const w = await open(SystemPage);
		const [pass, again] = w.findAll('input[type="password"]');
		await pass!.setValue("correct horse");
		await again!.setValue("correct hose");
		await w.get("form").trigger("submit");
		expect(w.get('[role="alert"]').text()).toBe(t("system.passphraseMismatch"));
		expect(download).not.toHaveBeenCalled();
		await again!.setValue("correct horse");
		await w.get("form").trigger("submit");
		await flushPromises();
		expect(download).toHaveBeenCalledWith("/api/download/backup", {
			passphrase: "correct horse",
		});
	});

	it("inspects an uploaded backup, then restores it with its passphrase or without credentials", async () => {
		results.upload = {
			uploadId: "u1",
			summary: {
				hostname: "kitchen",
				instanceId: "hub-1",
				createdAt: Date.UTC(2026, 11, 1),
				appVersion: "0.9.0",
				settings: true,
				layouts: true,
				pluginInstances: 2,
				credentialsIncluded: true,
			},
		};
		results["backup.restore"] = {};
		const w = await open(SystemPage);
		const file = w.get('input[type="file"]');
		Object.defineProperty(file.element, "files", {
			value: [new Blob(["x"])],
		});
		await file.trigger("change");
		await flushPromises();
		expect(w.text()).toContain("kitchen");
		expect(w.text()).toContain(t("system.contents.credentials"));
		const restorePass = w.findAll('input[type="password"]').at(-1)!;
		await restorePass.setValue("passphrase1");
		await button(w, t("system.restoreNow")).trigger("click");
		await flushPromises();
		expect(sent("backup.restore")).toEqual([
			{ uploadId: "u1", passphrase: "passphrase1" },
		]);
		expect(w.text()).toContain(t("system.restoreRestarting"));
	});

	it("restores without credentials when asked, and with no passphrase given", async () => {
		results.upload = {
			uploadId: "u2",
			summary: {
				hostname: "h",
				instanceId: "i",
				createdAt: 0,
				appVersion: "1",
				settings: false,
				layouts: false,
				pluginInstances: 0,
				credentialsIncluded: true,
			},
		};
		const w = await open(SystemPage);
		const file = w.get('input[type="file"]');
		Object.defineProperty(file.element, "files", { value: [new Blob(["x"])] });
		await file.trigger("change");
		await flushPromises();
		await w.get('input[type="checkbox"]').setValue(true);
		await button(w, t("system.restoreNow")).trigger("click");
		await flushPromises();
		expect(sent("backup.restore")).toEqual([
			{ uploadId: "u2", withoutCredentials: true },
		]);
	});

	it("ignores an empty file choice", async () => {
		const w = await open(SystemPage);
		const file = w.get('input[type="file"]');
		Object.defineProperty(file.element, "files", { value: [] });
		await file.trigger("change");
		await flushPromises();
		expect(uploadBackup).not.toHaveBeenCalled();
	});

	it("undoes a restore from the safety copy", async () => {
		results["backup.status"] = { lastSafetyCopyAt: Date.UTC(2026, 11, 2) };
		const w = await open(SystemPage);
		await button(w, t("system.undoRestore")).trigger("click");
		await flushPromises();
		expect(sent("backup.undoRestore")).toHaveLength(1);
		expect(w.text()).toContain(t("system.restoreRestarting"));
	});

	it("downloads diagnostics, compacts and prunes, then reloads storage", async () => {
		const w = await open(SystemPage);
		await button(w, t("system.downloadDiagnostics")).trigger("click");
		await flushPromises();
		expect(download).toHaveBeenCalledWith(
			"/api/download/diagnostics",
			undefined,
		);
		await button(w, t("system.compact")).trigger("click");
		await flushPromises();
		expect(w.get('[role="status"]').text()).toBe(t("system.compacted"));
		await button(w, t("system.prune")).trigger("click");
		await flushPromises();
		expect(sent("storage.pruneConfigHistory")).toEqual([{ keep: 1 }]);
		expect(w.get('[role="status"]').text()).toBe(
			t("system.pruned", { count: 3 }),
		);
		expect(sent("storage.summary")).toHaveLength(3);
	});
});

describe("Security page", () => {
	beforeEach(() => {
		results["account.status"] = {
			username: "admin",
			passwordChangedAt: Date.UTC(2026, 10, 1),
		};
		results["sessions.list"] = [
			{
				handle: "a",
				address: "192.168.1.5",
				userAgent: "Firefox",
				createdAt: 0,
				lastSeen: 0,
				current: true,
			},
			{
				handle: "b",
				address: "192.168.1.6",
				userAgent: "Safari",
				createdAt: 0,
				lastSeen: 0,
				current: false,
			},
		];
		results["pin.status"] = {
			set: true,
			lockedOutUntil: Date.UTC(2026, 11, 11),
		};
		results["audit.list"] = [
			{ at: 0, address: "192.168.1.5", op: "pin.set", outcome: "ok" },
			{
				at: 0,
				address: "192.168.1.6",
				op: "login",
				outcome: "denied",
				detail: "bad password",
			},
		];
		results["overview.read"] = { remote: { fingerprint: "AB:CD" } };
	});

	it("shows the account, sessions, PIN state, fingerprint and audit log", async () => {
		const w = await open(SecurityPage);
		expect(w.text()).toContain(t("security.username", { username: "admin" }));
		expect(w.text()).toContain("Safari");
		expect(w.text()).toContain(t("security.thisSession"));
		expect(w.text()).toContain("AB:CD");
		expect(w.text()).toContain(t("security.pinOn"));
		expect(w.text()).toContain("bad password");
		expect(sent("audit.list")).toEqual([{ limit: 200 }]);
	});

	it("changes the username, then reloads everything", async () => {
		const w = await open(SecurityPage);
		await w.get('input[pattern="[A-Za-z0-9._@-]+"]').setValue("owner");
		await w.findAll("form")[0]!.trigger("submit");
		await flushPromises();
		expect(sent("account.changeUsername")).toEqual([{ username: "owner" }]);
		expect(sent("account.status")).toHaveLength(2);
	});

	it("signs out one session or all others", async () => {
		const w = await open(SecurityPage);
		await button(w, t("security.signOut")).trigger("click");
		await flushPromises();
		expect(sent("sessions.revoke")).toEqual([{ handle: "b" }]);
		await button(w, t("security.signOutOthers")).trigger("click");
		await flushPromises();
		expect(sent("sessions.revokeAll")).toHaveLength(1);
		expect(w.get('[role="status"]').text()).toBe(t("security.othersSignedOut"));
	});

	it("sets a PIN only when both entries match, and removes it or clears a lockout", async () => {
		const w = await open(SecurityPage);
		const pins = w.findAll('input[inputmode="numeric"]');
		await pins[0]!.setValue("1234");
		await pins[1]!.setValue("1235");
		const form = w.findAll("form")[1]!;
		await form.trigger("submit");
		expect(w.get('[role="alert"]').text()).toBe(t("security.pinMismatch"));
		expect(sent("pin.set")).toHaveLength(0);
		await pins[1]!.setValue("1234");
		await form.trigger("submit");
		await flushPromises();
		expect(sent("pin.set")).toEqual([{ pin: "1234" }]);
		expect((pins[0]!.element as HTMLInputElement).value).toBe("");
		await button(w, t("security.removePin")).trigger("click");
		await flushPromises();
		expect(sent("pin.remove")).toHaveLength(1);
		await button(w, t("security.clearLockout")).trigger("click");
		await flushPromises();
		expect(sent("pin.clearLockout")).toHaveLength(1);
		expect(w.get('[role="status"]').text()).toBe(t("security.lockoutCleared"));
	});

	it("shows a failed action's message", async () => {
		failures["pin.remove"] = new Error("Needs the password");
		const w = await open(SecurityPage);
		await button(w, t("security.removePin")).trigger("click");
		await flushPromises();
		expect(w.get('[role="alert"]').text()).toBe("Needs the password");
	});
});

describe("Health page", () => {
	const view = {
		items: {
			"plugin:media": {
				id: "plugin:media",
				status: "degraded",
				reason: "Slow",
				since: 0,
			},
		},
		overall: "degraded",
		plugins: [
			{
				instanceId: "media",
				pluginId: "jellyfin",
				status: "degraded",
				reason: "Slow",
			},
		],
		stopped: [
			{ instanceId: "off", pluginId: "immich", enabled: false },
			{ instanceId: "later", pluginId: "mealie", enabled: true },
		],
		host: {
			uptimeSec: 3600,
			loadAverage: [0.5, 0.25, 0.1],
			memory: { freeBytes: 1e9, totalBytes: 4e9 },
			disk: { freeBytes: 1e10, totalBytes: 3e10 },
			cpuTemperatureC: 51.4,
		},
		credentials: { mode: "encrypted" },
		remote: { state: "running" },
	};

	it("shows the health tree, plugins, stopped instances and host figures", async () => {
		results["health.read"] = view;
		const w = await open(HealthPage);
		expect(w.text()).toContain("plugin:media");
		expect(w.text()).toContain("Slow");
		expect(w.get('[data-stopped="off"]').text()).toContain(
			t("health.turnedOff"),
		);
		expect(w.get('[data-stopped="later"]').text()).toContain(
			t("health.notStarted"),
		);
		expect(w.text()).toContain("0.50 / 0.25 / 0.10");
		expect(w.text()).toContain(t("health.temperature", { celsius: "51" }));
		expect(w.text()).toContain(t(`credentials.modes.encrypted`));
	});

	it("follows the live health stream, restarts an instance, and stops following when left", async () => {
		results["health.read"] = view;
		const w = await open(HealthPage);
		healthListeners[0]!({
			items: {
				"core:mqtt": { id: "core:mqtt", status: "ok", since: 0 },
			},
			overall: "ok",
		});
		await flushPromises();
		expect(w.text()).toContain("core:mqtt");
		expect(w.text()).not.toContain("plugin:media");
		await button(w, t("health.restart")).trigger("click");
		await flushPromises();
		expect(sent("plugins.restart")).toEqual([{ instanceId: "media" }]);
		expect(w.text()).toContain(t("health.restarted"));
		w.unmount();
		expect(stopEvents).toHaveBeenCalled();
	});

	it("says when there are no plugins, and leaves out figures it does not have", async () => {
		results["health.read"] = {
			...view,
			plugins: [],
			stopped: [],
			host: { ...view.host, disk: null, cpuTemperatureC: null },
			credentials: null,
		};
		const w = await open(HealthPage);
		expect(w.text()).toContain(t("health.noPlugins"));
		expect(w.text()).not.toContain(t("health.credentials"));
	});

	it("shows why the health could not be read", async () => {
		failures["health.read"] = new Error("Hub unreachable");
		const w = await open(HealthPage);
		expect(w.text()).toContain("Hub unreachable");
	});
});

describe("Plugin sign-in", () => {
	const instances = [
		{
			instanceId: "media",
			plugin: "jellyfin",
			signedIn: false,
			methods: ["quick-connect", "password"],
		},
		{
			instanceId: "kids",
			plugin: "jellyfin",
			signedIn: true,
			methods: ["password"],
		},
	];
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
		results["signIn.status"] = { instances };
	});
	afterEach(() => vi.useRealTimers());

	it("shows nothing without instances that sign in", async () => {
		results["signIn.status"] = { instances: [] };
		const w = await open(SignInCard);
		expect(w.find("[data-sign-in]").exists()).toBe(false);
	});

	it("shows only one instance inside its own card", async () => {
		const w = await open(SignInCard, { only: "kids" });
		expect(w.text()).toContain("kids");
		expect(w.text()).not.toContain("media");
		expect(w.find("h4").exists()).toBe(true);
	});

	it("signs in with a password sent once, and clears it from the form", async () => {
		results["signIn.start"] = {
			status: "done",
			account: "Ann",
			warnings: ["Old server"],
		};
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.withPassword")).trigger("click");
		await w.get("form input:not([type=password])").setValue("ann");
		await w.get('input[type="password"]').setValue("hunter2");
		await w.get("form").trigger("submit");
		await flushPromises();
		expect(sent("signIn.start")).toEqual([
			{
				instanceId: "media",
				method: "password",
				username: "ann",
				password: "hunter2",
			},
		]);
		expect(w.get('[role="status"]').text()).toContain(
			t("signIn.doneAs", { instance: "media", account: "Ann" }),
		);
		expect(w.text()).toContain("Old server");
		expect(w.emitted("changed")).toHaveLength(1);
		expect(w.find("form").exists()).toBe(false);
	});

	it("shows a failed password sign-in", async () => {
		results["signIn.start"] = { status: "failed", message: "Wrong password" };
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.withPassword")).trigger("click");
		await w.get("form input:not([type=password])").setValue("ann");
		await w.get('input[type="password"]').setValue("x");
		await w.get("form").trigger("submit");
		await flushPromises();
		expect(w.get('[role="alert"]').text()).toBe("Wrong password");
	});

	it("treats a code in answer to a password as a failure", async () => {
		results["signIn.start"] = {
			status: "code",
			signInId: "s",
			code: "1",
			expiresInSec: 1,
		};
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.withPassword")).trigger("click");
		await w.get("form").trigger("submit");
		await flushPromises();
		expect(w.get('[role="alert"]').text()).toBe(t("common.failed"));
	});

	it("shows a Quick Connect code and polls until it is approved", async () => {
		results["signIn.start"] = {
			status: "code",
			signInId: "s1",
			code: "123456",
			expiresInSec: 300,
		};
		let polls = 0;
		results["signIn.poll"] = () =>
			++polls === 1
				? { status: "pending" }
				: polls === 2
					? Promise.reject(new Error("network"))
					: { status: "done", warnings: [] };
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.quickConnect")).trigger("click");
		await flushPromises();
		expect(w.get("[data-quick-connect]").text()).toContain("123456");
		for (let i = 0; i < 3; i++) {
			await vi.advanceTimersByTimeAsync(3000);
			await flushPromises();
		}
		expect(polls).toBe(3);
		expect(w.get('[role="status"]').text()).toBe(
			t("signIn.done", { instance: "media" }),
		);
	});

	it("stops a Quick Connect code that expires", async () => {
		results["signIn.start"] = {
			status: "code",
			signInId: "s1",
			code: "123456",
			expiresInSec: 2,
		};
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.quickConnect")).trigger("click");
		await flushPromises();
		await vi.advanceTimersByTimeAsync(3000);
		await flushPromises();
		expect(w.get('[role="alert"]').text()).toBe(t("signIn.expired"));
		expect(sent("signIn.poll")).toHaveLength(0);
	});

	it("finishes at once when Quick Connect needs no code, and cancels one that has", async () => {
		results["signIn.start"] = { status: "done", warnings: [] };
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.quickConnect")).trigger("click");
		await flushPromises();
		expect(w.get('[role="status"]').text()).toBe(
			t("signIn.done", { instance: "media" }),
		);
		results["signIn.start"] = {
			status: "code",
			signInId: "s9",
			code: "9",
			expiresInSec: 60,
		};
		await button(w, t("signIn.quickConnect")).trigger("click");
		await flushPromises();
		await button(w, t("signIn.cancel")).trigger("click");
		expect(sent("signIn.cancel")).toEqual([{ signInId: "s9" }]);
		expect(w.find("[data-quick-connect]").exists()).toBe(false);
	});

	it("cancels a waiting code when the page is left", async () => {
		results["signIn.start"] = {
			status: "code",
			signInId: "s2",
			code: "2",
			expiresInSec: 60,
		};
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.quickConnect")).trigger("click");
		await flushPromises();
		w.unmount();
		expect(sent("signIn.cancel")).toEqual([{ signInId: "s2" }]);
	});

	it("gives up Quick Connect when it cannot start", async () => {
		failures["signIn.start"] = new Error("Quick Connect is off");
		const w = await open(SignInCard, { only: "media" });
		await button(w, t("signIn.quickConnect")).trigger("click");
		await flushPromises();
		expect(w.get('[role="alert"]').text()).toBe("Quick Connect is off");
		expect(w.find("[data-quick-connect]").exists()).toBe(false);
	});

	it("signs an instance out", async () => {
		const w = await open(SignInCard);
		await button(w, t("signIn.signOut")).trigger("click");
		await flushPromises();
		expect(sent("signIn.signOut")).toEqual([{ instanceId: "kids" }]);
		expect(w.emitted("changed")).toHaveLength(1);
		expect(sent("signIn.status")).toHaveLength(2);
	});
});
