import type { PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import type { PluginInstanceConfig } from "../src/plugins/host";
import { makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const weather = (condition: string): PluginDefinition => ({
	pluginId: "wx",
	version: "1",
	provides: ["weather.current", "lists"],
	start(ctx) {
		ctx.publish("weather.current", {
			condition,
			temperature: 10,
			updatedAt: "2026-11-21T07:00:00Z",
		});
		ctx.publish("lists", {
			version: 1,
			updatedAt: "2026-11-21T07:00:00Z",
			lists: [{ id: "l1", name: condition, kind: "todo", items: [] }],
		});
	},
	commands: { "lists.add": () => null },
});

const instance = (id: string, restricted = false): PluginInstanceConfig => ({
	instanceId: id,
	pluginId: "wx",
	entry: "in-process",
	settings: {},
	credentials: {},
	grants: [],
	dataDir: "/tmp/x",
	...(restricted ? { restricted: true } : {}),
});

describe("restricted instances (ADR-029)", () => {
	it("are never the default provider or part of a merged view, but are published per instance", async () => {
		const core = makeCore({
			pluginLauncher: inProcessLauncher({
				wx: (c) => weather(c.instanceId === "kids" ? "snow" : "rain"),
			}),
		});
		core.plugins.add(instance("adults"));
		await vi.advanceTimersByTimeAsync(10);
		// The restricted one publishes later, so it would be the freshest.
		core.plugins.add(instance("kids", true));
		await vi.advanceTimersByTimeAsync(10);
		expect(
			core.state.get("plugins.capabilities.weather.current"),
		).toMatchObject({ provider: "adults" });
		expect(
			Object.keys(core.state.get("plugins.merged.lists") as object),
		).toEqual(["adults"]);
		expect(
			core.state.get("plugins.byInstance.kids.weather.current"),
		).toMatchObject({ provider: "kids", data: { condition: "snow" } });
		expect(core.capabilities.publicEntry("lists", "kids")).toBeUndefined();
		expect(core.capabilities.publicEntry("lists", "adults")).toBeDefined();
	});

	it("refuses commands and queries that name a restricted instance", async () => {
		const core = makeCore({
			pluginLauncher: inProcessLauncher({ wx: () => weather("snow") }),
		});
		core.plugins.add(instance("kids", true));
		await vi.advanceTimersByTimeAsync(10);
		const r = await core.invoke(
			"lists.add",
			{ list: "kids/l1", text: "sweets" },
			ui,
		);
		expect(r).toMatchObject({ status: "failed", code: "unknown-list" });
		const q = await core.queries.query("photos", "photos.get", {
			id: "kids/asset-1",
		});
		expect(q).toMatchObject({ ok: false, error: { code: "not-allowed" } });
	});

	it("is set only by the host, and forgotten with the instance", async () => {
		const core = makeCore({
			pluginLauncher: inProcessLauncher({ wx: () => weather("rain") }),
		});
		core.plugins.add(instance("kids", true));
		await vi.advanceTimersByTimeAsync(10);
		expect(core.capabilities.isRestricted("kids")).toBe(true);
		const removed = core.plugins.remove("kids");
		await vi.advanceTimersByTimeAsync(5000);
		await removed;
		expect(core.capabilities.isRestricted("kids")).toBe(false);
		expect(core.state.get("plugins.byInstance.kids")).toBeUndefined();
	});
});
