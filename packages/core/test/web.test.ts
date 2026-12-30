import type { PluginDefinition, WebWidgetDecl } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sanitizeWebWidgets, webInScope } from "../src/plugins/host";
import { inProcessLauncher } from "../src/plugins/in-process";
import { RETRY_MS } from "../src/widgets/web";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const decl: WebWidgetDecl = {
	key: "jellyfin",
	name: "Jellyfin",
	icon: "tv",
	startUrl: "https://media.example.lan/web/",
	scope: { kind: "domain", host: "media.example.lan" },
	media: true,
	holdWhileOpen: false,
	resumeWindowMs: 86_400_000,
};

function plugin(): PluginDefinition {
	return {
		pluginId: "site",
		version: "1",
		provides: [],
		webWidgets: () => [decl],
		start() {},
		signIn: async (p) => {
			if (p.action === "quick-connect")
				return { status: "code", code: "123456", state: "secret-1" };
			if (p.action === "poll")
				return p.state === "secret-1"
					? {
							status: "done",
							credentials: { accessToken: "t" },
							account: "Hub",
						}
					: { status: "pending" };
			return { status: "failed", code: "auth", message: "refused" };
		},
	};
}

async function setup() {
	const core = makeCore({
		pluginLauncher: inProcessLauncher({ site: plugin }),
	});
	core.plugins.add({
		instanceId: "jf",
		pluginId: "site",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "/tmp/jf",
	});
	await vi.advanceTimersByTimeAsync(10);
	const views = () => core.state.get("widgets.web");
	const status = () => core.state.get("widgets.webStatus");
	return { core, views, status };
}

describe("web widget declarations (ADR-033)", () => {
	it("keeps only scoped declarations whose start page is inside the scope", () => {
		expect(sanitizeWebWidgets([decl])).toHaveLength(1);
		expect(
			sanitizeWebWidgets([
				{ ...decl, scope: { kind: "open" } },
				{ ...decl, startUrl: "https://elsewhere.example/" },
				{ ...decl, startUrl: "file:///etc/passwd" },
				{ ...decl, key: "Bad Key" },
			]),
		).toEqual([]);
		expect(
			webInScope("https://a.media.example.lan/x", {
				kind: "domain",
				host: "media.example.lan",
				subdomains: true,
			}),
		).toBe(true);
		expect(webInScope("https://media.example.lan.evil/", decl.scope)).toBe(
			false,
		);
		expect(
			webInScope("https://www.youtube.com/watch", {
				kind: "locked",
				origins: ["https://www.youtube.com"],
			}),
		).toBe(true);
	});

	it("takes a letter as the page's key for the next item, and nothing that does more", () => {
		const key = (nextKey: unknown, extra: object = {}) =>
			sanitizeWebWidgets([{ ...decl, ...extra, nextKey }])[0]!.nextKey;
		expect(key("Shift+N")).toBe("Shift+N");
		expect(key("N")).toBe("N");
		for (const other of ["Enter", "Escape", "Control+W", "Shift+Tab", "n", 7])
			expect(key(other), String(other)).toBeUndefined();
		// Without the media bridge the hub cannot tell that the page plays.
		expect(key("N", { media: false })).toBeUndefined();
		// A page for phones has no keyboard shortcuts.
		expect(key("N", { mobileSite: true, mobile: true })).toBeUndefined();
	});

	it("takes a search as two pages of the site itself, and nothing that leads elsewhere", () => {
		const good = {
			results: { path: "/results", param: "search_query" },
			item: { path: "/watch/v1.2/", param: "v" },
			finds: "video",
		};
		const search = (given: unknown, extra: object = {}) =>
			sanitizeWebWidgets([{ ...decl, ...extra, search: given }])[0]!.search;
		expect(search({ ...good, more: 1 })).toEqual(good);
		expect(search({ ...good, item: { path: "/", param: "v" } })).toBeTruthy();
		// Other pages of the same items, each the beginning of a path.
		const paths = (itemPaths: unknown) =>
			search({ ...good, itemPaths })!.itemPaths;
		expect(
			paths(["/shorts/", "/a", "/", "//b/", "/../", "/c/d/", 7, "/e?f/"]),
		).toEqual(["/shorts/", "/c/d/"]);
		expect(paths(["/a/", "/b/", "/c/", "/d/", "/e/"])).toHaveLength(4);
		for (const none of ["/shorts/", [], ["shorts"]])
			expect(paths(none)).toBeUndefined();
		for (const path of [
			"watch",
			"//evil.example",
			"https://evil.example/",
			"/a/../b",
			"/.hidden",
			"/a//b",
			"/watch?v=1",
			"/watch#x",
			"/wat ch",
			`/${"a".repeat(100)}`,
			good.results.path,
			7,
		])
			expect(
				search({ ...good, item: { path, param: "v" } }),
				String(path),
			).toBeUndefined();
		for (const param of ["", "a=b", "a&b", "a".repeat(21), 7])
			expect(
				search({ ...good, item: { path: "/watch", param } }),
				String(param),
			).toBeUndefined();
		for (const bad of [
			undefined,
			null,
			"video",
			{ ...good, results: undefined },
			{ ...good, finds: "cats" },
		])
			expect(search(bad)).toBeUndefined();
		// The hub has to see that it plays, and a page for phones is another page.
		expect(search(good, { media: false })).toBeUndefined();
		expect(search(good, { mobileSite: true, mobile: true })).toBeUndefined();
	});

	it("takes a few other names, each one line of text", () => {
		const names = (given: unknown) =>
			sanitizeWebWidgets([{ ...decl, names: given }])[0]!.names;
		expect(names(["Films", " Movie\nnight ", 7, "", "x".repeat(70)])).toEqual([
			"Films",
			"Movie night",
			"x".repeat(60),
		]);
		expect(names(Array.from({ length: 12 }, (_, i) => `n${i}`))).toHaveLength(
			8,
		);
		for (const none of [undefined, [], "Films", [""]])
			expect(names(none)).toBeUndefined();
	});
});

describe("skipping and muting a page (ADR-050)", () => {
	const tube: WebWidgetDecl = {
		...decl,
		startUrl: "https://media.example.lan/",
		nextKey: "Shift+N",
		position: { param: "t", paths: ["/watch"] },
	};
	/** Two web apps: one with a key for its next item, one without. */
	async function start() {
		vi.useFakeTimers();
		const core = makeCore({
			pluginLauncher: inProcessLauncher({
				site: () => ({ ...plugin(), webWidgets: () => [tube] }),
				plain: () => ({ ...plugin(), webWidgets: () => [decl] }),
			}),
		});
		const open = async (instanceId: string, pluginId: string, zone: string) => {
			core.plugins.add({
				instanceId,
				pluginId,
				entry: "x",
				settings: {},
				credentials: {},
				grants: [],
				dataDir: "/tmp/x",
			});
			await vi.advanceTimersByTimeAsync(10);
			const r = await core.invoke<{ widgetId: string }>(
				"widget.open",
				{ configured: `web-${instanceId}-jellyfin`, target: { zone } },
				ui,
			);
			if (r.status !== "ok") throw new Error("not opened");
			return r.value.widgetId;
		};
		const id = await open("a", "site", "adult");
		const other = await open("b", "plain", "shared");
		const plays = (widgetId: string) =>
			core.web.report(widgetId, { audible: true, media: "playing" });
		const control = () => core.state.get("widgets.web")[id]!.control;
		const muted = () =>
			Object.entries(core.state.get("widgets.web"))
				.filter(([, view]) => view.muted)
				.map(([widgetId]) => widgetId);
		/** "ok", or why not. */
		const run = async (commandId: string, args: object = {}, as = ui) => {
			const r = await core.invoke(commandId, args, as);
			return r.status === "ok"
				? "ok"
				: r.status === "failed"
					? r.code
					: r.status;
		};
		return { core, id, other, plays, control, muted, run };
	}
	const page = (path: string) => `https://media.example.lan${path}`;

	it("presses the page's own key for the next one, open or in the background", async () => {
		const { core, id, plays, control, run } = await start();
		plays(id);
		expect(core.state.get("media.web")).toMatchObject({ next: true });
		expect(await run("media.next")).toBe("ok");
		expect(control()).toMatchObject({ action: "next", key: "Shift+N" });
		const { seq } = control()!;
		await run("widget.minimise", { widgetId: id });
		expect(await run("web.media", { widgetId: id, action: "next" })).toBe("ok");
		expect(control()!.seq).toBeGreaterThan(seq);
		expect(
			await run("web.media", { widgetId: id, action: "next" }, mqtt as never),
		).toBe("rejected");
	});

	it("goes back only to an item the page has just come from", async () => {
		const { core, id, plays, control, run } = await start();
		plays(id);
		const back = () => core.state.get("media.web")!.previous === true;
		for (const [now, from, can] of [
			["/watch?v=1", null, false],
			["/watch?v=1", "/", false],
			// The same one, from another place in it.
			["/watch?v=1", "/watch?v=1&t=60", false],
			["/", "/watch?v=1", false],
			["/watch?v=2&t=5", "/watch?v=1", true],
		] as const) {
			core.web.report(id, { url: page(now), cameFrom: from && page(from) });
			expect(back(), `${now} from ${from}`).toBe(can);
			expect(await run("media.previous")).toBe(can ? "ok" : "no-previous");
		}
		expect(control()).toMatchObject({ action: "previous" });
		// Kept with the page, and never told to anything but the hub's own state.
		expect(core.state.get("widgets.webStatus")[id]).not.toHaveProperty(
			"cameFrom",
		);
	});

	it("says that a page without a key can only be skipped on it", async () => {
		const { core, other, plays, run } = await start();
		plays(other);
		expect(core.state.get("media.web")).not.toHaveProperty("next");
		for (const action of ["next", "previous"]) {
			expect(await run(`media.${action}`)).toBe("cannot-skip");
			expect(await run("web.media", { widgetId: other, action })).toBe(
				"cannot-skip",
			);
		}
		expect(core.state.get("widgets.web")[other]!.control).toBeUndefined();
	});

	it("stays muted over the page's next items, until another page plays or it stops", async () => {
		const { core, id, other, plays, muted, run } = await start();
		plays(id);
		await run("media.mute", { muted: true });
		expect(muted()).toEqual([id]);
		expect(core.state.get("media.web")).toMatchObject({ muted: true });
		await run("media.next");
		core.web.report(id, { audible: false });
		plays(id);
		expect(muted()).toEqual([id]);
		plays(other);
		expect(muted()).toEqual([]);
		await run("media.mute", { muted: true });
		expect(muted()).toEqual([other]);
		await run("web.media", { widgetId: other, action: "stop" });
		expect(muted()).toEqual([]);
		// Closed, it leaves nothing muted for the next page.
		plays(id);
		await run("media.mute", { muted: true });
		await run("widget.close", { widgetId: id });
		expect(core.web.muted()).toBe(false);
	});
});

describe("web widgets in the core (ADR-033)", () => {
	it("keeps a long in-scope navigation in scope, such as a sign-in with tokens", () => {
		const scope = {
			kind: "locked" as const,
			origins: ["https://accounts.youtube.com"],
		};
		// Google's last sign-in step carries long tokens in the URL.
		const setSid = `https://accounts.youtube.com/accounts/SetSID?ssdc=1&sidt=${"a".repeat(3000)}&continue=${encodeURIComponent("https://www.youtube.com/signin?next=%2F")}`;
		expect(setSid.length).toBeGreaterThan(2000);
		expect(webInScope(setSid, scope)).toBe(true);
		expect(webInScope(`https://evil.example/?${"a".repeat(3000)}`, scope)).toBe(
			false,
		);
		// A declaration's own start page is still limited.
		expect(
			sanitizeWebWidgets([
				{
					...decl,
					startUrl: `https://media.example.lan/web/?${"a".repeat(2100)}`,
				},
			]),
		).toEqual([]);
	});

	it("offers a declared web widget as an app and describes its view", async () => {
		const { core, views } = await setup();
		const apps = core.state.get("settings.widgets");
		expect(apps["web-jf-jellyfin"]).toMatchObject({
			name: "Jellyfin",
			icon: "tv",
		});
		expect(core.state.get("widgets.available")).toContain("web-jf-jellyfin");
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-jf-jellyfin", target: { zone: "adult" } },
			ui,
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		expect(views()[id]).toMatchObject({
			instanceId: "jf",
			partition: "persist:jf",
			url: "https://media.example.lan/web/",
			media: true,
			frame: null,
		});
		const frame = { x: 0, y: 100, width: 1080, height: 600, zoom: 1 };
		await core.invoke("web.frame", { widgetId: id, frame }, ui);
		expect(views()[id]!.frame).toEqual(frame);
		expect(
			(await core.invoke("web.frame", { widgetId: id, frame }, mqtt)).status,
		).not.toBe("ok");
	});

	it("resumes the page it was on, and holds and pauses as an audible source", async () => {
		const { core, views, status } = await setup();
		const open = async () => {
			const r = await core.invoke<{ widgetId: string }>(
				"widget.open",
				{ configured: "web-jf-jellyfin", target: { zone: "adult" } },
				ui,
			);
			if (r.status !== "ok") throw new Error("not opened");
			return r.value.widgetId;
		};
		const id = await open();
		core.web.report(id, { url: "https://media.example.lan/web/#/book?id=1" });
		core.web.report(id, { audible: true, title: "A film" });
		expect(core.state.get(`widgets.instances.${id}.holds`)).toBe(true);
		expect(core.state.get("media.session")).toMatchObject({
			active: true,
			source: "web",
			title: "A film",
		});
		// MQTT pauses the hub's session: the shell is asked to pause the page.
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		expect(views()[id]!.control).toMatchObject({ action: "pause" });
		core.web.report(id, { audible: false });
		expect(status()[id]!.pausedBy).toBe("hub");
		// The doorbell pauses an audible page and plays it again afterwards.
		core.web.report(id, { audible: true });
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		const seq = views()[id]!.control!.seq;
		expect(views()[id]!.control!.action).toBe("pause");
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		expect(views()[id]!.control).toMatchObject({ action: "play" });
		expect(views()[id]!.control!.seq).toBeGreaterThan(seq);
		// The bridge sees it playing while Electron says it is not audible: the doorbell still
		// pauses it, and plays it again.
		core.web.report(id, { audible: false, media: "playing" });
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		expect(views()[id]!.control!.action).toBe("pause");
		expect(status()[id]!.pausedBy).toBe("doorbell");
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		expect(views()[id]!.control).toMatchObject({ action: "play" });
		// It plays again, then the person pauses it in the page.
		core.web.report(id, { audible: true, media: "playing" });
		core.web.report(id, { audible: false, media: "paused" });
		// Minimised while paused: its view goes. Reopened: the same page.
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		expect(views()[id]).toBeUndefined();
		const again = await open();
		expect(views()[again]!.url).toBe(
			"https://media.example.lan/web/#/book?id=1",
		);
		// Start over loads the start page again, as a new generation.
		const generation = views()[again]!.generation;
		await core.invoke("widget.reset", { widgetId: again }, ui);
		expect(views()[again]).toMatchObject({
			url: "https://media.example.lan/web/",
		});
		expect(views()[again]!.generation).toBeGreaterThan(generation);
	});
});

describe("sign-in through a short-lived plugin (ADR-031)", () => {
	it("returns the code, then the credentials, and never joins the hub", async () => {
		const core = makeCore({
			pluginLauncher: inProcessLauncher({ site: plugin }),
		});
		vi.useRealTimers();
		const config = {
			instanceId: "signin-jf",
			pluginId: "site",
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "/tmp/jf",
		};
		expect(
			await core.plugins.signIn(config, {
				settings: {},
				dataDir: "/tmp/jf",
				action: "quick-connect",
			}),
		).toEqual({ status: "code", code: "123456", state: "secret-1" });
		expect(
			await core.plugins.signIn(config, {
				settings: {},
				dataDir: "/tmp/jf",
				action: "poll",
				state: "secret-1",
			}),
		).toEqual({
			status: "done",
			credentials: { accessToken: "t" },
			account: "Hub",
		});
		expect(core.plugins.instanceIds()).toEqual([]);
	});
});

describe("typing and the view cap (design 4.2)", () => {
	const open = async (core: ReturnType<typeof makeCore>, zone = "adult") => {
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-jf-jellyfin", target: { zone } },
			ui,
		);
		if (r.status !== "ok") throw new Error("not opened");
		return r.value.widgetId;
	};
	const frame = { x: 0, y: 0, width: 10, height: 10, zoom: 1 };

	it("passes typing straight to the shell: UI-only, never in state, events or logs", async () => {
		vi.useFakeTimers();
		const logs: string[] = [];
		const core = makeCore({
			pluginLauncher: inProcessLauncher({ site: plugin }),
			logSink: (e) => logs.push(JSON.stringify(e)),
		});
		core.plugins.add({
			instanceId: "jf",
			pluginId: "site",
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "/tmp/jf",
		});
		await vi.advanceTimersByTimeAsync(10);
		const events: string[] = [];
		core.events.on("*", (e) => events.push(JSON.stringify(e)));
		const typed: unknown[] = [];
		core.web.onType = (id, t) => typed.push([id, t]);
		const id = await open(core);
		const type = (args: object, ctx: typeof ui | typeof mqtt = ui) =>
			core.invoke("web.type", { widgetId: id, ...args }, ctx);
		// Nobody can see the page yet.
		expect((await type({ text: "hunter2" })).status).toBe("failed");
		await core.invoke("web.frame", { widgetId: id, frame }, ui);
		expect((await type({ text: "hunter2" })).status).toBe("ok");
		expect((await type({ key: "Enter" })).status).toBe("ok");
		// The keyboard leaves the page no height: hidden, its field still takes the text.
		await core.invoke("web.frame", { widgetId: id, frame: null }, ui);
		expect((await type({ key: "Backspace" })).status).toBe("ok");
		await core.invoke("web.frame", { widgetId: id, frame }, ui);
		for (const bad of [
			{ key: "F12" },
			{ text: "" },
			{ text: "x".repeat(33) },
			{ text: "hunter2", key: "Enter" },
			{},
		])
			expect((await type(bad)).status).toBe("rejected");
		expect((await type({ text: "hunter2" }, mqtt)).status).toBe("rejected");
		expect(typed).toEqual([
			[id, { text: "hunter2" }],
			[id, { key: "Enter" }],
			[id, { key: "Backspace" }],
		]);
		expect(JSON.stringify(core.state.get(""))).not.toContain("hunter2");
		expect(logs.join() + events.join()).not.toContain("hunter2");
	});

	it("suspends the least used open page over the cap, and never one that plays", async () => {
		vi.useFakeTimers();
		const core = makeCore({
			webViewCap: 1,
			pluginLauncher: inProcessLauncher({ site: plugin }),
		});
		for (const instanceId of ["a", "b"])
			core.plugins.add({
				instanceId,
				pluginId: "site",
				entry: "in-process",
				settings: {},
				credentials: {},
				grants: [],
				dataDir: "/tmp/x",
			});
		await vi.advanceTimersByTimeAsync(10);
		const start = async (i: string, zone: string) => {
			const r = await core.invoke<{ widgetId: string }>(
				"widget.open",
				{ configured: `web-${i}-jellyfin`, target: { zone } },
				ui,
			);
			if (r.status !== "ok") throw new Error("not opened");
			await core.invoke("web.frame", { widgetId: r.value.widgetId, frame }, ui);
			await vi.advanceTimersByTimeAsync(10);
			return r.value.widgetId;
		};
		const live = () => Object.keys(core.state.get("widgets.web"));
		const suspended = () => core.state.get("widgets.webSuspended");
		const a = await start("a", "adult");
		const b = await start("b", "shared");
		expect(live()).toEqual([b]);
		expect(suspended()).toEqual([a]);
		await core.invoke("widget.focus", { widgetId: a }, ui);
		expect(live()).toEqual([a]);
		// Its frame is remembered, since the renderer has no change to report.
		expect(core.state.get("widgets.web")[a]!.frame).toEqual(frame);
		core.web.report(a, { audible: true, media: "playing" });
		await vi.advanceTimersByTimeAsync(10);
		await core.invoke("widget.focus", { widgetId: b }, ui);
		expect(live()).toContain(a);
		// The cap is full, so the other waits.
		expect(suspended()).toEqual([b]);
		core.stop();
	});
});

describe("a web app's health", () => {
	async function start() {
		vi.useFakeTimers();
		const core = makeCore({
			pluginLauncher: inProcessLauncher({
				site: () => ({
					...plugin(),
					webWidgets: () => [decl],
				}),
			}),
		});
		core.plugins.add({
			instanceId: "jf",
			pluginId: "site",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "/tmp/jf",
		});
		await vi.advanceTimersByTimeAsync(10);
		const views = () => core.state.get("widgets.web");
		const health = () => core.state.get("health.items")["web:jf"];
		return { core, views, health };
	}
	const open = async (core: ReturnType<typeof makeCore>) => {
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-jf-jellyfin", target: { zone: "adult" } },
			ui,
		);
		if (r.status !== "ok") throw new Error("not opened");
		return r.value.widgetId;
	};

	it("says when its page stopped or could not load, and when it is well again", async () => {
		const { core, health } = await start();
		const id = await open(core);
		expect(health()).toBeUndefined();
		core.web.report(id, { crashed: true });
		expect(health()).toMatchObject({
			status: "degraded",
			reason: "Jellyfin stopped working",
		});
		await core.invoke("web.reload", { widgetId: id }, ui);
		expect(health()).toBeUndefined();
		core.web.report(id, { failed: true });
		expect(health()?.reason).toBe("Jellyfin could not be loaded");
		// Closed, there is nothing wrong with it.
		await core.invoke("widget.close", { widgetId: id }, ui);
		expect(health()).toBeUndefined();
		core.stop();
	});

	it("tries a page that could not load again by itself, until it can", async () => {
		const { core, views, health } = await start();
		const id = await open(core);
		const gen = () => views()[id]!.generation;
		const first = gen();
		core.web.report(id, { failed: true });
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(gen()).toBe(first + 1);
		core.web.report(id, { loading: true });
		core.web.report(id, { failed: true });
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(gen()).toBe(first + 2);
		core.web.report(id, { failed: false });
		expect(health()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(RETRY_MS + 1_000);
		expect(gen()).toBe(first + 2);
		core.stop();
	});
});
