import type { PluginDefinition, WidgetTemplate } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoredConfiguredWidget } from "../src";
import { inProcessLauncher } from "../src/plugins/in-process";
import type { PluginInstanceConfig } from "../src/plugins/host";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

/** A photos and lists provider whose answers say which instance gave them. */
const library = (
	instanceId: string,
	widgets?: WidgetTemplate[],
): PluginDefinition => ({
	pluginId: "lib",
	version: "1",
	provides: ["photos", "lists"],
	...(widgets ? { widgets } : {}),
	queries: {
		"photos.timeline": () => ({
			months: [{ month: "2026-11", count: instanceId.length }],
		}),
	},
	start(ctx) {
		ctx.publish("lists", {
			version: 1,
			updatedAt: "2026-11-21T07:00:00Z",
			lists: [{ id: "l1", name: instanceId, kind: "todo", items: [] }],
		});
	},
	commands: { "lists.add": () => null },
});

const instance = (id: string, restricted = false): PluginInstanceConfig => ({
	instanceId: id,
	pluginId: "lib",
	entry: "in-process",
	settings: {},
	credentials: {},
	grants: [],
	dataDir: "/tmp/x",
	...(restricted ? { restricted: true } : {}),
});

function setup(templates?: WidgetTemplate[]) {
	return makeCore({
		pluginLauncher: inProcessLauncher({
			lib: (c) => library(c.instanceId, templates),
		}),
	});
}

type Core = ReturnType<typeof setup>;

/** Stopping an instance waits for its shutdown grace on the fake clock. */
/**
 * Set up configured widgets as the admin remote does (ADR-029): directly on the
 * settings service, because the panel's `settings.update` command no longer takes `widgets`.
 */
function adminUpdate(
	core: ReturnType<typeof setup>,
	patch: Record<string, unknown>,
): { status: "ok" } | { status: "error"; code?: string } {
	try {
		core.settings.update(patch);
		return { status: "ok" };
	} catch (error) {
		return { status: "error", code: (error as { code?: string }).code };
	}
}

async function settle(p: Promise<void>): Promise<void> {
	await vi.advanceTimersByTimeAsync(5_000);
	await p;
	await vi.advanceTimersByTimeAsync(10);
}

const published = (core: Core) => core.state.get("settings.widgets") ?? {};

const kidsPhotos: StoredConfiguredWidget = {
	id: "kids-photos",
	type: "photos",
	name: "Kids' photos",
	sources: { photos: { mode: "prefer", instances: ["kids", "kids2"] } },
};

const timelineCount = async (core: Core, widgetId?: string) => {
	const r = await core.queries.query(
		"photos",
		"photos.timeline",
		{},
		undefined,
		widgetId,
	);
	return r.ok
		? (r.result as { months: Array<{ count: number }> }).months[0]!.count
		: r.error.code;
};

describe("configured widgets (ADR-029)", () => {
	it("has a default configured widget per launchable type, and pins by configured id", async () => {
		const core = setup();
		const all = published(core);
		expect(all.photos).toMatchObject({
			id: "photos",
			type: "photos",
			icon: "image",
			isDefault: true,
			hidden: false,
			sources: {},
		});
		expect(all.clock).toBeUndefined();
		// Not set up yet: nothing provides photos.
		expect(core.state.get("widgets.available")).not.toContain("photos");
		core.plugins.add(instance("adults"));
		await vi.advanceTimersByTimeAsync(10);
		expect(core.state.get("widgets.available")).toContain("photos");

		const bad = await core.invoke(
			"settings.update",
			{ pinnedApps: ["photos", "kids-photos"] },
			ui,
		);
		expect(bad).toMatchObject({ code: "invalid-pinned-apps" });
		const ok = adminUpdate(core, {
			widgets: [kidsPhotos],
			pinnedApps: ["photos", "kids-photos"],
		});
		expect(ok.status).toBe("ok");
		expect(published(core)["kids-photos"]).toMatchObject({
			name: "Kids' photos",
			icon: "image",
			isDefault: false,
		});
	});

	it("keeps setting up apps off the panel (ADR-029)", async () => {
		const core = setup();
		expect(
			await core.invoke("settings.update", { widgets: [kidsPhotos] }, ui),
		).toMatchObject({ status: "rejected", reason: "invalid-args" });
		expect(published(core)["kids-photos"]).toBeUndefined();
	});

	it("refuses mappings the type cannot use", async () => {
		const core = setup();
		const tryWidgets = (widgets: unknown[]) => adminUpdate(core, { widgets });
		expect(
			await tryWidgets([
				{ ...kidsPhotos, sources: { lists: { mode: "all", instances: [] } } },
			]),
		).toMatchObject({ code: "invalid-widgets" });
		expect(
			await tryWidgets([
				{ ...kidsPhotos, sources: { photos: { mode: "all", instances: [] } } },
			]),
		).toMatchObject({ code: "invalid-widgets" });
		expect(await tryWidgets([{ ...kidsPhotos, hidden: true }])).toMatchObject({
			code: "invalid-widgets",
		});
		expect(await tryWidgets([{ id: "clock", type: "clock" }])).toMatchObject({
			code: "invalid-widgets",
		});
		expect(await tryWidgets([{ id: "lists", type: "photos" }])).toMatchObject({
			code: "invalid-widgets",
		});
		// A type's own app may be hidden.
		expect(
			await tryWidgets([{ id: "photos", type: "photos", hidden: true }]),
		).toMatchObject({ status: "ok" });
		expect(published(core).photos?.hidden).toBe(true);
	});

	it("opens a configured widget, resolves its sources and resumes per configured widget", async () => {
		const core = setup();
		core.plugins.add(instance("adults"));
		core.plugins.add(instance("kids", true));
		await vi.advanceTimersByTimeAsync(10);
		adminUpdate(core, { widgets: [kidsPhotos] });
		expect(core.state.get("widgets.available")).toContain("kids-photos");

		const adults = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ type: "photos" },
			ui,
		);
		const adultId = adults.status === "ok" ? adults.value.widgetId : "";
		await core.invoke("widget.minimise", { widgetId: adultId }, ui);
		const kids = await core.invoke<{ widgetId: string; resumed: boolean }>(
			"widget.open",
			{ configured: "kids-photos" },
			ui,
		);
		expect(kids).toMatchObject({ status: "ok", value: { resumed: false } });
		const kidsId = kids.status === "ok" ? kids.value.widgetId : "";
		expect(kidsId).not.toBe(adultId);
		expect(core.state.get(`widgets.instances.${kidsId}`)).toMatchObject({
			type: "photos",
			configured: "kids-photos",
		});
		expect(core.state.get(`widgets.sources.${kidsId}`)).toEqual({
			photos: ["kids"],
		});
		// The adult app's default mapping publishes nothing to follow.
		expect(core.state.get(`widgets.sources.${adultId}`)).toEqual({});

		// Opening the type again resumes the adult app, not the kids' one.
		const again = await core.invoke<{ widgetId: string; resumed: boolean }>(
			"widget.open",
			{ type: "photos" },
			ui,
		);
		expect(again).toMatchObject({
			status: "ok",
			value: { widgetId: adultId, resumed: true },
		});
		expect(
			await core.invoke("widget.open", { configured: "nope" }, ui),
		).toMatchObject({ code: "unknown-widget" });
		expect(
			await core.invoke(
				"widget.open",
				{ configured: "kids-photos", type: "lists" },
				ui,
			),
		).toMatchObject({ code: "unknown-widget" });
		// MQTT may open a configured widget too (no exposure change).
		expect(
			await core.invoke("widget.open", { configured: "kids-photos" }, mqtt),
		).toMatchObject({ status: "ok" });
	});

	it("routes a widget's queries to its mapping and refuses other sources", async () => {
		const core = setup();
		core.plugins.add(instance("adults"));
		core.plugins.add(instance("kids", true));
		await vi.advanceTimersByTimeAsync(10);
		adminUpdate(core, { widgets: [kidsPhotos] });
		const kids = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "kids-photos" },
			ui,
		);
		const kidsId = kids.status === "ok" ? kids.value.widgetId : "";

		// "kids".length is 4, "adults".length is 6.
		expect(await timelineCount(core, kidsId)).toBe(4);
		expect(await timelineCount(core)).toBe(6);
		const other = await core.queries.query(
			"photos",
			"photos.get",
			{ id: "adults/a1" },
			undefined,
			kidsId,
		);
		expect(other).toMatchObject({ ok: false, error: { code: "not-allowed" } });
		// Mapped now, so the restricted instance's ids are reachable without a widget id too
		// (the hub player loads items the widget handed it).
		const named = await core.queries.query("photos", "photos.timeline", {
			people: ["kids/p1"],
		});
		expect(named).toMatchObject({ ok: true });
	});

	it("falls back along the preference list, never outside it, and starts over on a new source", async () => {
		const core = setup();
		core.plugins.add(instance("adults"));
		core.plugins.add(instance("kids", true));
		core.plugins.add(instance("kids2", true));
		await vi.advanceTimersByTimeAsync(10);
		adminUpdate(core, { widgets: [kidsPhotos] });
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "kids-photos" },
			ui,
		);
		const id = opened.status === "ok" ? opened.value.widgetId : "";
		await core.invoke(
			"widget.snapshot",
			{ widgetId: id, snapshot: { a: 1 } },
			ui,
		);
		expect(core.state.get(`widgets.instances.${id}`)).toMatchObject({
			sources: { photos: "kids" },
			snapshot: { a: 1 },
		});

		await settle(core.plugins.remove("kids"));
		expect(core.state.get(`widgets.sources.${id}`)).toEqual({
			photos: ["kids2"],
		});
		const moved = core.state.get(`widgets.instances.${id}`) as {
			generation?: number;
			snapshot?: unknown;
			sources?: unknown;
		};
		expect(moved?.generation).toBe(1);
		expect(moved?.snapshot).toBeUndefined();
		expect(moved?.sources).toEqual({ photos: "kids2" });
		expect(await timelineCount(core, id)).toBe(5);

		// Every listed instance gone: unavailable, never the adults' library.
		await settle(core.plugins.remove("kids2"));
		expect(core.state.get(`widgets.sources.${id}`)).toEqual({ photos: [] });
		expect(await timelineCount(core, id)).toBe("unavailable");
		expect(core.state.get("widgets.available")).not.toContain("kids-photos");
		// The widget keeps its last source while there is none, so nothing restarts.
		expect(
			(core.state.get(`widgets.instances.${id}`) as { generation?: number })
				?.generation,
		).toBe(1);
	});

	it("lets lists commands act on a restricted instance only once a mapping names it", async () => {
		const core = setup();
		core.plugins.add(instance("kids", true));
		await vi.advanceTimersByTimeAsync(10);
		const add = () =>
			core.invoke("lists.add", { list: "kids/l1", text: "sweets" }, ui);
		expect(await add()).toMatchObject({ code: "unknown-list" });
		adminUpdate(core, {
			widgets: [
				{
					id: "kids-lists",
					type: "lists",
					sources: { lists: { mode: "all", instances: ["kids"] } },
				},
			],
		});
		expect(await add()).toMatchObject({ status: "ok" });
		// Still never in the merged view other widgets read.
		expect(core.state.get("plugins.merged.lists")).toEqual({});
	});

	it("adds configured widgets from plugin templates once, and forgets a removed instance", async () => {
		const core = setup([
			{
				key: "books",
				type: "photos",
				name: "Sam's photos",
				icon: "image",
				capabilities: ["photos"],
			},
			{
				key: "kids-only",
				type: "lists",
				name: "Kids' lists",
				capabilities: ["lists"],
				restricted: true,
			},
		]);
		core.plugins.add(instance("sam"));
		await vi.advanceTimersByTimeAsync(10);
		expect(published(core)["sam-books"]).toMatchObject({
			type: "photos",
			name: "Sam's photos",
			sources: { photos: { mode: "prefer", instances: ["sam"] } },
			origin: { instanceId: "sam", template: "books" },
		});
		// The restricted-only template does not apply to an unrestricted instance.
		expect(published(core)["sam-kids-only"]).toBeUndefined();

		// Removed by the owner: a restart does not bring it back.
		adminUpdate(core, { widgets: [], pinnedApps: [] });
		await settle(core.plugins.replace(instance("sam")));
		await vi.advanceTimersByTimeAsync(10);
		expect(published(core)["sam-books"]).toBeUndefined();

		core.plugins.add(instance("kid", true));
		await vi.advanceTimersByTimeAsync(10);
		expect(published(core)["kid-kids-only"]).toMatchObject({
			sources: { lists: { mode: "all", instances: ["kid"] } },
		});
		await core.invoke("settings.update", { pinnedApps: ["kid-kids-only"] }, ui);
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "kid-kids-only" },
			ui,
		);
		const id = opened.status === "ok" ? opened.value.widgetId : "";

		// Gone from the host configuration: its app is removed, unpinned and closed.
		await settle(core.plugins.remove("kid"));
		core.configuredWidgets.forgetInstance("kid");
		expect(published(core)["kid-kids-only"]).toBeUndefined();
		expect(core.settings.get().pinnedApps).toEqual([]);
		expect(core.state.get(`widgets.instances.${id}`)).toBeUndefined();
		expect(core.settings.get().widgetTemplatesApplied).toEqual(["sam/books"]);
	});

	it("puts a type's own app back on the default when its mapped instance is forgotten", async () => {
		const core = setup();
		core.plugins.add(instance("adults"));
		await vi.advanceTimersByTimeAsync(10);
		adminUpdate(core, {
			widgets: [
				{
					id: "photos",
					type: "photos",
					name: "Ours",
					sources: { photos: { mode: "prefer", instances: ["gone"] } },
				},
			],
		});
		core.configuredWidgets.forgetMissing(["adults"]);
		expect(published(core).photos).toMatchObject({ name: "Ours", sources: {} });
	});
});
