import {
	PluginError,
	type ListsState,
	type PluginDefinition,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import type { PluginInstanceConfig } from "../src/plugins/host";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const state = (readOnly = false): ListsState => ({
	version: 1,
	updatedAt: "2026-11-23T08:00:00Z",
	lists: [
		{
			id: "shop",
			name: "Shopping",
			kind: "shopping",
			readOnly,
			groups: [{ id: "dairy", name: "Dairy", order: 1 }],
			items: [
				{ id: "i1", text: "Milk", checked: false, position: 0, group: "dairy" },
			],
		},
	],
});

function listPlugin(received: unknown[], readOnly = false): PluginDefinition {
	return {
		pluginId: "list-test",
		version: "1.0.0",
		provides: ["lists"],
		commands: {
			"lists.add": (args) => {
				received.push(["lists.add", args]);
			},
			"lists.check": (args) => {
				received.push(["lists.check", args]);
			},
			"lists.remove": () => {
				throw new PluginError("refused", "Mealie said no");
			},
		},
		start(ctx) {
			ctx.publish("lists", state(readOnly));
		},
	};
}

const config = (instanceId: string): PluginInstanceConfig => ({
	instanceId,
	pluginId: "list-test",
	entry: "in-process",
	settings: {},
	credentials: {},
	grants: [],
	dataDir: "/tmp/x",
});

async function setup(readOnly = false) {
	const received: unknown[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			"list-test": () => listPlugin(received, readOnly),
		}),
	});
	core.plugins.add(config("mealie"));
	await vi.advanceTimersByTimeAsync(0);
	return { core, received };
}

describe("lists capability", () => {
	it("publishes every provider's lists with prefixed ids", async () => {
		const received: unknown[] = [];
		const core = makeCore({
			pluginLauncher: inProcessLauncher({
				"list-test": () => listPlugin(received),
			}),
		});
		core.plugins.add(config("mealie"));
		core.plugins.add(config("ha"));
		await vi.advanceTimersByTimeAsync(0);
		const merged = core.state.get("plugins.merged.lists") as Record<
			string,
			{ data: ListsState }
		>;
		expect(Object.keys(merged).sort()).toEqual(["ha", "mealie"]);
		const list = merged.mealie!.data.lists[0]!;
		expect(list.id).toBe("mealie/shop");
		expect(list.groups?.[0]?.id).toBe("mealie/dairy");
		expect(list.items[0]).toMatchObject({
			id: "mealie/i1",
			group: "mealie/dairy",
		});
		core.stop();
	});

	it("rejects malformed lists", async () => {
		const core = makeCore();
		expect(
			core.capabilities.update("x", "lists", {
				version: 1,
				updatedAt: "",
				lists: [{ id: "a", name: "A", kind: "shopping", items: [{ id: "i" }] }],
			}),
		).toBe(false);
		core.stop();
	});
});

describe("lists commands (ADR-023)", () => {
	it("routes a change to the list's provider with its own ids", async () => {
		const { core, received } = await setup();
		expect(
			await core.invoke(
				"lists.add",
				{ list: "mealie/shop", text: "  Eggs  " },
				ui,
			),
		).toEqual({ status: "ok", value: undefined });
		expect(
			await core.invoke(
				"lists.check",
				{ list: "mealie/shop", item: "mealie/i1" },
				ui,
			),
		).toMatchObject({ status: "ok" });
		expect(received).toEqual([
			["lists.add", { list: "shop", text: "Eggs" }],
			["lists.check", { list: "shop", item: "i1" }],
		]);
		core.stop();
	});

	it("is UI-only in v1", async () => {
		const { core } = await setup();
		expect(
			await core.invoke(
				"lists.add",
				{ list: "mealie/shop", text: "Eggs" },
				mqtt,
			),
		).toMatchObject({ status: "rejected", reason: "not-exposed" });
		core.stop();
	});

	it("refuses unknown lists and items, mixed providers and empty text", async () => {
		const { core, received } = await setup();
		const failed = async (commandId: string, args: unknown) =>
			((await core.invoke(commandId, args, ui)) as { code?: string }).code;
		expect(await failed("lists.add", { list: "mealie/nope", text: "x" })).toBe(
			"unknown-list",
		);
		expect(await failed("lists.add", { list: "shop", text: "x" })).toBe(
			"unknown-list",
		);
		expect(
			await failed("lists.check", { list: "mealie/shop", item: "mealie/i9" }),
		).toBe("unknown-item");
		expect(
			await failed("lists.check", { list: "mealie/shop", item: "ha/i1" }),
		).toBe("mixed-providers");
		expect(
			await failed("lists.add", { list: "mealie/shop", text: "   " }),
		).toBe("invalid-text");
		expect(
			await failed("lists.add", { list: "mealie/shop", text: "x".repeat(201) }),
		).toBe("invalid-text");
		expect(received).toEqual([]);
		core.stop();
	});

	it("refuses read-only lists and commands the provider does not support", async () => {
		const ro = await setup(true);
		expect(
			await ro.core.invoke("lists.add", { list: "mealie/shop", text: "x" }, ui),
		).toMatchObject({ status: "failed", code: "read-only" });
		ro.core.stop();
		const { core } = await setup();
		expect(
			await core.invoke(
				"lists.uncheck",
				{ list: "mealie/shop", item: "mealie/i1" },
				ui,
			),
		).toMatchObject({ status: "failed", code: "read-only" });
		core.stop();
	});

	it("passes on a provider's refusal code", async () => {
		const { core } = await setup();
		expect(
			await core.invoke(
				"lists.remove",
				{ list: "mealie/shop", item: "mealie/i1" },
				ui,
			),
		).toMatchObject({ status: "failed", code: "refused" });
		core.stop();
	});

	it("fails as unavailable when the provider is not running", async () => {
		const { core } = await setup();
		const stopped = core.plugins.stopAll();
		await vi.advanceTimersByTimeAsync(5_000);
		await stopped;
		expect(
			await core.invoke("lists.add", { list: "mealie/shop", text: "x" }, ui),
		).toMatchObject({ status: "failed", code: "unavailable" });
		core.stop();
	});
});
