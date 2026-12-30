import type { WebWidgetDecl } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	declarativeConnection,
	declarativeWebWidgets,
	type DeclarativeManifest,
} from "../src/plugins/declarative";
import type { PluginInstanceConfig } from "../src/plugins/host";
import { sanitizeWebWidgets } from "../src/plugins/host";
import { positionUrl } from "../src/widgets/web";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const adults: WebWidgetDecl = {
	key: "tube",
	name: "Tube",
	icon: "video",
	startUrl: "https://www.tube.example/",
	scope: {
		kind: "locked",
		origins: ["https://www.tube.example", "https://accounts.tube.example"],
	},
	media: true,
	resumeWindowMs: 86_400_000,
	position: { param: "t", paths: ["/watch"] },
	maxVideoHeight: 1080,
};
const kids: WebWidgetDecl = {
	...adults,
	key: "tube-kids",
	name: "Kids TV",
	startUrl: "https://www.kids.example/",
	scope: { kind: "locked", origins: ["https://www.kids.example"] },
};
const manifest: DeclarativeManifest = {
	version: "0.1.0",
	webWidgets: [adults, kids],
};

const config = (
	instanceId: string,
	settings: Record<string, unknown>,
): PluginInstanceConfig => ({
	instanceId,
	pluginId: "tube",
	entry: "/plugins/tube/package.json",
	settings,
	credentials: {},
	grants: [],
	dataDir: `/tmp/${instanceId}`,
});

function setup() {
	const core = makeCore({
		pluginLauncher: (c) => declarativeConnection(manifest, c),
	});
	const views = () => core.state.get("widgets.web");
	const open = async (configured: string) => {
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured, target: { zone: "adult" } },
			ui,
		);
		if (r.status !== "ok") throw new Error(`not opened: ${r.status}`);
		return r.value.widgetId;
	};
	return { core, views, open };
}

describe("declarative plugins (ADR-033)", () => {
	it("offers the declaration an instance chooses, with its overrides", () => {
		expect(declarativeWebWidgets(manifest, {})).toEqual([adults]);
		const [k] = declarativeWebWidgets(manifest, {
			declaration: "tube-kids",
			name: "  Sam's films ",
			zoom: 1.25,
			extraOrigins: [
				"https://www.kids.example/path",
				"https://help.kids.example",
				"http://plain.example",
				"not a url",
			],
		});
		expect(k).toMatchObject({
			key: "tube-kids",
			name: "Sam's films",
			// People still call it what it is.
			names: ["Kids TV"],
			zoom: 1.25,
			scope: {
				kind: "locked",
				origins: ["https://www.kids.example", "https://help.kids.example"],
			},
		});
		// The manifest itself is never changed by an instance's settings.
		expect(kids.scope).toEqual({
			kind: "locked",
			origins: ["https://www.kids.example"],
		});
		expect(() =>
			declarativeWebWidgets(manifest, { declaration: "other" }),
		).toThrow(/tube, tube-kids/);
	});

	it("keeps the declaration an instance was created with (YouTube D1)", async () => {
		const kept: Record<string, string> = {};
		const core = makeCore({
			pluginLauncher: (c) =>
				declarativeConnection(manifest, c, {
					...(kept[c.instanceId] ? { createdAs: kept[c.instanceId] } : {}),
					keep: (key) => (kept[c.instanceId] = key),
				}),
		});
		core.plugins.add(config("kids-tv", { declaration: "tube-kids" }));
		await vi.advanceTimersByTimeAsync(10);
		expect(kept).toEqual({ "kids-tv": "tube-kids" });
		// Switched to the adults' declaration in its settings: refused, so no wider scope.
		const replaced = core.plugins.replace(
			config("kids-tv", { declaration: "tube" }),
		);
		await vi.advanceTimersByTimeAsync(3000);
		await replaced;
		expect(core.plugins.status("kids-tv")).toMatchObject({
			status: "degraded",
			reason: expect.stringMatching(/created as "tube-kids"/),
		});
		expect(core.state.get("widgets.available")).not.toContain(
			"web-kids-tv-tube",
		);
		// Leaving the setting out means the first declaration, which is a switch too.
		const again = core.plugins.replace(config("kids-tv", {}));
		await vi.advanceTimersByTimeAsync(3000);
		await again;
		expect(core.plugins.status("kids-tv")?.status).toBe("degraded");
		expect(kept).toEqual({ "kids-tv": "tube-kids" });
	});

	it("refuses to start when it cannot keep the declaration", async () => {
		const core = makeCore({
			pluginLauncher: (c) =>
				declarativeConnection(manifest, c, {
					keep: () => {
						throw new Error("read-only");
					},
				}),
		});
		core.plugins.add(config("kids-tv", { declaration: "tube-kids" }));
		await vi.advanceTimersByTimeAsync(10);
		expect(core.plugins.status("kids-tv")).toMatchObject({
			status: "degraded",
			reason: expect.stringMatching(/Could not record/),
		});
	});

	it("keeps the new declaration fields only when well formed", () => {
		const [kept] = sanitizeWebWidgets([adults]);
		expect(kept).toEqual(adults);
		const [dropped] = sanitizeWebWidgets([
			{
				...adults,
				media: false,
				zoom: 9,
				maxVideoHeight: 100_000,
				position: { param: "t" },
			},
		]);
		expect(dropped).not.toHaveProperty("zoom");
		expect(dropped).not.toHaveProperty("maxVideoHeight");
		// Position needs the media bridge, which reads it.
		expect(dropped).not.toHaveProperty("position");
		const [bad] = sanitizeWebWidgets([
			{ ...adults, position: { param: "t&x=1", paths: ["/watch"] } },
		]);
		expect(bad).not.toHaveProperty("position");
	});

	it("starts instances with no process, each in its own partition", async () => {
		const { core, views, open } = setup();
		core.plugins.add(config("tube-sam", { name: "Sam's Tube" }));
		core.plugins.add(config("tube-alex", { name: "Alex's Tube" }));
		core.plugins.add(config("kids-tv", { declaration: "tube-kids" }));
		await vi.advanceTimersByTimeAsync(10);
		expect(core.plugins.status("kids-tv")).toMatchObject({
			status: "ok",
			provides: [],
		});
		const sam = await open("web-tube-sam-tube");
		expect(views()[sam]).toMatchObject({
			partition: "persist:tube-sam",
			url: "https://www.tube.example/",
			zoom: 1,
			maxVideoHeight: 1080,
		});
		const kidsId = await open("web-kids-tv-tube-kids");
		expect(views()[kidsId]).toMatchObject({
			partition: "persist:kids-tv",
			url: "https://www.kids.example/",
			scope: { kind: "locked", origins: ["https://www.kids.example"] },
		});
		// Heartbeats are answered, so the instances stay up.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(core.plugins.status("tube-sam")?.status).toBe("ok");
	});

	it("reports a declaration the plugin does not have, and has no test or sign-in", async () => {
		const { core } = setup();
		core.plugins.add(config("bad", { declaration: "nope" }));
		await vi.advanceTimersByTimeAsync(10);
		expect(core.plugins.status("bad")).toMatchObject({
			status: "degraded",
			reason: expect.stringMatching(/No web widget declaration "nope"/),
		});
		await expect(
			core.plugins.probe(config("probe", {}), 1000),
		).resolves.toMatchObject({ ok: false, code: "not-supported" });
	});

	it("holds while a video plays, muted or not, and resumes at the position played", async () => {
		const { core, views, open } = setup();
		core.plugins.add(config("tube-sam", {}));
		await vi.advanceTimersByTimeAsync(10);
		const id = await open("web-tube-sam-tube");
		const holds = () => core.state.get(`widgets.instances.${id}.holds`);
		const snapshot = () =>
			(core.state.get(`widgets.instances.${id}.snapshot`) as { url?: string })
				?.url;
		core.web.report(id, { url: "https://www.tube.example/watch?v=abc" });
		expect(holds()).toBe(false);
		// Playing muted holds; paused does not.
		core.web.report(id, { media: "playing", position: 5 });
		expect(holds()).toBe(true);
		expect(snapshot()).toBe("https://www.tube.example/watch?v=abc&t=5");
		// Small moves do not rewrite the snapshot; 10 s or more do.
		core.web.report(id, { position: 12 });
		expect(snapshot()).toBe("https://www.tube.example/watch?v=abc&t=5");
		core.web.report(id, { position: 125 });
		expect(snapshot()).toBe("https://www.tube.example/watch?v=abc&t=125");
		core.web.report(id, { media: "paused" });
		expect(holds()).toBe(false);
		// The page drops the parameter: the position kept stays.
		core.web.report(id, { url: "https://www.tube.example/watch?v=abc" });
		expect(snapshot()).toBe("https://www.tube.example/watch?v=abc&t=125");
		// Another video starts without the last one's position.
		core.web.report(id, { url: "https://www.tube.example/watch?v=def" });
		expect(snapshot()).toBe("https://www.tube.example/watch?v=def");
		core.web.report(id, { position: 30 });
		expect(snapshot()).toBe("https://www.tube.example/watch?v=def&t=30");
		// Pages other than /watch keep no position.
		core.web.report(id, {
			url: "https://www.tube.example/results?q=x",
			position: 40,
		});
		expect(snapshot()).toBe("https://www.tube.example/results?q=x");
		core.web.report(id, { url: "https://www.tube.example/watch?v=def" });
		core.web.report(id, { position: 300 });
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		const again = await open("web-tube-sam-tube");
		expect(views()[again]!.url).toBe(
			"https://www.tube.example/watch?v=def&t=300",
		);
	});

	it("starts an instance's web widgets over once its site data is cleared", async () => {
		const { core, views, open } = setup();
		core.plugins.add(config("tube-sam", {}));
		core.plugins.add(config("tube-alex", {}));
		await vi.advanceTimersByTimeAsync(10);
		const kept = await open("web-tube-sam-tube");
		core.web.report(kept, { url: "https://www.tube.example/feed/history" });
		await core.invoke("widget.minimise", { widgetId: kept }, ui);
		const other = await open("web-tube-alex-tube");
		core.web.report(other, { url: "https://www.tube.example/feed/you" });
		const sam = await open("web-tube-sam-tube");
		core.web.report(sam, { url: "https://www.tube.example/feed/history" });
		const generation = views()[sam]!.generation;
		expect(core.web.startOver("tube-sam")).toBeGreaterThan(0);
		// The open one reloads its start page as a new generation.
		expect(views()[sam]).toMatchObject({ url: "https://www.tube.example/" });
		expect(views()[sam]!.generation).toBeGreaterThan(generation);
		expect(core.state.get(`widgets.instances.${sam}.snapshot`)).toBeUndefined();
		// Another instance's widget keeps its page.
		expect(
			(core.state.get(`widgets.instances.${other}.snapshot`) as { url: string })
				?.url,
		).toBe("https://www.tube.example/feed/you");
	});

	it("sets the position parameter only on the listed paths", () => {
		const pos = { param: "t", paths: ["/watch"] };
		expect(positionUrl("https://x.example/watch?v=1&t=3", pos, 61.9)).toBe(
			"https://x.example/watch?v=1&t=61",
		);
		expect(positionUrl("https://x.example/watch?v=1&t=3", pos, 0, true)).toBe(
			"https://x.example/watch?v=1",
		);
		expect(positionUrl("https://x.example/", pos, 5)).toBeNull();
		expect(positionUrl("https://x.example/a", { param: "t" }, 5)).toBe(
			"https://x.example/a?t=5",
		);
	});
});

describe("web media in the background (ADR-033)", () => {
	async function playing() {
		const { core, views, open } = setup();
		core.plugins.add(config("tube-sam", {}));
		core.plugins.add(config("kids-tv", { declaration: "tube-kids" }));
		await vi.advanceTimersByTimeAsync(10);
		const id = await open("web-tube-sam-tube");
		core.web.report(id, {
			url: "https://www.tube.example/watch?v=abc",
			audible: true,
			media: "playing",
			title: "A song",
			artist: "A channel",
		});
		const web = () => core.state.get("media.web");
		return { core, views, open, id, web };
	}

	it("keeps a minimised page playing, hidden, and shows it in Now playing", async () => {
		const { core, views, id, web } = await playing();
		expect(web()).toMatchObject({
			widgetId: id,
			title: "A song",
			artist: "A channel",
			name: "Tube",
			state: "playing",
			background: false,
		});
		await core.invoke(
			"web.frame",
			{ widgetId: id, frame: { x: 0, y: 0, width: 500, height: 300, zoom: 1 } },
			ui,
		);
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		expect(views()[id]).toMatchObject({ frame: null });
		expect(web()).toMatchObject({ background: true, state: "playing" });
		expect(core.state.get("media.session")).toMatchObject({
			active: true,
			source: "web",
		});
		// Still playing an hour later: the view stays.
		core.web.report(id, { position: 600 });
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(views()[id]).toBeDefined();
		// Reopened from Now playing: the same view, not reloaded.
		const generation = views()[id]!.generation;
		const again = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-tube-sam-tube", target: { zone: "adult" } },
			ui,
		);
		expect(again).toMatchObject({ status: "ok", value: { widgetId: id } });
		expect(views()[id]!.generation).toBe(generation);
		expect(web()).toMatchObject({ background: false });
	});

	it("is paused and played by id from Now playing, and ends 10 minutes after a pause", async () => {
		const { core, views, id, web } = await playing();
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		expect(
			(await core.invoke("web.media", { widgetId: id, action: "pause" }, ui))
				.status,
		).toBe("ok");
		expect(views()[id]!.control).toMatchObject({ action: "pause" });
		core.web.report(id, { audible: false, media: "paused" });
		expect(web()).toMatchObject({ state: "paused", pausedBy: "hub" });
		// Play without a player reaches it too, though it is not audible.
		expect((await core.invoke("media.play", {}, ui)).status).toBe("ok");
		expect(views()[id]!.control).toMatchObject({ action: "play" });
		core.web.report(id, { audible: true, media: "playing" });
		await core.invoke("web.media", { widgetId: id, action: "pause" }, ui);
		core.web.report(id, { audible: false, media: "paused" });
		await vi.advanceTimersByTimeAsync(9 * 60_000);
		expect(views()[id]).toBeDefined();
		await vi.advanceTimersByTimeAsync(2 * 60_000);
		expect(views()[id]).toBeUndefined();
		expect(web()).toBeNull();
		// The page and position are kept for resuming.
		expect(
			(core.state.get(`widgets.instances.${id}.snapshot`) as { url: string })
				?.url,
		).toBe("https://www.tube.example/watch?v=abc");
		// Not reachable from the UI once its view is gone; MQTT never.
		expect(
			(await core.invoke("web.media", { widgetId: id, action: "play" }, ui))
				.status,
		).not.toBe("ok");
	});

	it("ends at once on Stop, on Close, or when it was not playing", async () => {
		const stop = await playing();
		await stop.core.invoke("widget.minimise", { widgetId: stop.id }, ui);
		await stop.core.invoke(
			"web.media",
			{ widgetId: stop.id, action: "stop" },
			ui,
		);
		expect(stop.views()[stop.id]).toBeUndefined();
		expect(
			(
				await stop.core.invoke(
					"web.media",
					{ widgetId: stop.id, action: "play" },
					mqtt,
				)
			).status,
		).not.toBe("ok");

		const close = await playing();
		await close.core.invoke("widget.close", { widgetId: close.id }, ui);
		expect(close.views()[close.id]).toBeUndefined();

		const quiet = await playing();
		quiet.core.web.report(quiet.id, { audible: false, media: "paused" });
		await quiet.core.invoke("widget.minimise", { widgetId: quiet.id }, ui);
		expect(quiet.views()[quiet.id]).toBeUndefined();
	});

	it("rides out the silence between two videos, but not more", async () => {
		const { core, views, id } = await playing();
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		core.web.report(id, { audible: false, media: "playing" });
		await vi.advanceTimersByTimeAsync(20_000);
		expect(views()[id]).toBeDefined();
		core.web.report(id, { audible: true });
		core.web.report(id, { audible: false });
		await vi.advanceTimersByTimeAsync(25_000);
		expect(views()[id]).toBeDefined();
		await vi.advanceTimersByTimeAsync(15_000);
		expect(views()[id]).toBeUndefined();
	});

	it("is paused by another web widget's sound and by the doorbell, which plays it again", async () => {
		const { core, views, open, id, web } = await playing();
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		expect(views()[id]!.control).toMatchObject({ action: "pause" });
		core.web.report(id, { audible: false, media: "paused" });
		expect(web()).toMatchObject({ pausedBy: "doorbell" });
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		expect(views()[id]!.control).toMatchObject({ action: "play" });
		core.web.report(id, { audible: true, media: "playing" });
		const kids = await open("web-kids-tv-tube-kids");
		core.web.report(kids, { audible: true, media: "playing" });
		expect(views()[id]!.control).toMatchObject({ action: "pause" });
		core.web.report(id, { audible: false, media: "paused" });
		expect(web()).toMatchObject({ widgetId: kids, state: "playing" });
		expect(views()[id]).toBeDefined();
	});
});

describe("a web video on screen for the idle rules (design 4.7)", () => {
	it("is watching while an open widget plays a video, muted or not, but not audio or in the background", async () => {
		const { core, open } = setup();
		core.plugins.add(config("tube-sam", {}));
		await vi.advanceTimersByTimeAsync(10);
		const id = await open("web-tube-sam-tube");
		expect(core.web.watching()).toBeNull();
		core.web.report(id, { media: "playing", video: true });
		expect(core.web.watching()).toBe(id);
		core.web.report(id, { media: "playing", video: false });
		expect(core.web.watching()).toBeNull();
		core.web.report(id, { media: "paused", video: true });
		expect(core.web.watching()).toBeNull();
		core.web.report(id, { audible: true, media: "playing", video: true });
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		expect(core.web.watching()).toBeNull();
	});
});

describe("Back, Forward and a page's minimum width (ADR-033)", () => {
	it("passes Back and Forward to the shell for an open web widget, from the UI only", async () => {
		const { core, views, open } = setup();
		core.plugins.add(config("kids-tv", { declaration: "tube-kids" }));
		await vi.advanceTimersByTimeAsync(10);
		const id = await open("web-kids-tv-tube-kids");
		expect(views()[id]!.nav).toBeUndefined();
		await core.invoke("web.navigate", { widgetId: id, action: "back" }, ui);
		const first = views()[id]!.nav!;
		expect(first.action).toBe("back");
		await core.invoke("web.navigate", { widgetId: id, action: "back" }, ui);
		expect(views()[id]!.nav!.seq).toBeGreaterThan(first.seq);
		expect(
			(
				await core.invoke(
					"web.navigate",
					{ widgetId: id, action: "forward" },
					mqtt,
				)
			).status,
		).not.toBe("ok");
		core.web.report(id, { canGoBack: true, canGoForward: false });
		expect(core.state.get(`widgets.webStatus.${id}`)).toMatchObject({
			canGoBack: true,
			canGoForward: false,
		});
	});

	it("keeps a declared minimum width within its bounds", () => {
		const [kept] = sanitizeWebWidgets([{ ...adults, minWidth: 1010 }]);
		expect(kept!.minWidth).toBe(1010);
		const [dropped] = sanitizeWebWidgets([{ ...adults, minWidth: 10 }]);
		expect(dropped).not.toHaveProperty("minWidth");
	});
});

describe("a page's mobile site (ADR-033)", () => {
	const offering: DeclarativeManifest = {
		version: "0.1.0",
		webWidgets: [{ ...adults, mobileSite: true }, kids],
	};

	it("is used only where the declaration offers it, and only when the instance chooses it", () => {
		expect(declarativeWebWidgets(offering, {})[0]).not.toHaveProperty("mobile");
		expect(
			declarativeWebWidgets(offering, { mobileSite: true })[0],
		).toMatchObject({ mobileSite: true, mobile: true });
		// Kids TV has none: the instance says so rather than starting.
		expect(() =>
			declarativeWebWidgets(offering, {
				declaration: "tube-kids",
				mobileSite: true,
			}),
		).toThrow(/has no mobile site/);
		// A plugin cannot use it without declaring the site has one.
		const [checked] = sanitizeWebWidgets([{ ...adults, mobile: true }]);
		expect(checked).not.toHaveProperty("mobile");
	});

	it("reaches the shell for that instance's views only", async () => {
		const core = makeCore({
			pluginLauncher: (c) => declarativeConnection(offering, c),
		});
		core.plugins.add(config("tube-sam", { mobileSite: true }));
		core.plugins.add(config("tube-alex", {}));
		await vi.advanceTimersByTimeAsync(10);
		const open = async (configured: string) => {
			const r = await core.invoke<{ widgetId: string }>(
				"widget.open",
				{ configured, target: { zone: "adult" } },
				ui,
			);
			if (r.status !== "ok") throw new Error("not opened");
			return core.state.get("widgets.web")[r.value.widgetId]!;
		};
		expect((await open("web-tube-sam-tube")).mobile).toBe(true);
		expect((await open("web-tube-alex-tube")).mobile).toBeUndefined();
	});
});
