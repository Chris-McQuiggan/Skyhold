import type { EntityInfo, PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingConfirmation } from "../src/commands/confirmations";
import { inProcessLauncher } from "../src/plugins/in-process";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const entity = (
	id: string,
	access: EntityInfo["access"],
	actions: string[],
	extra: Partial<EntityInfo> = {},
): EntityInfo => ({
	id,
	name: id,
	domain: id.split(".")[0]!,
	state: "off",
	access,
	actions,
	...extra,
});

function plugin(calls: unknown[]): PluginDefinition {
	return {
		pluginId: "ha",
		version: "1",
		provides: ["entities"],
		commands: { "entities.call": (args) => void calls.push(args) },
		start(ctx) {
			ctx.publish("entities", {
				version: 1,
				updatedAt: "2026-01-01T08:00:00Z",
				entities: [
					entity("light.kitchen", "allowed", ["turn_on", "turn_off"]),
					entity("lock.front", "allowed", ["lock", "unlock"], {
						pinActions: ["unlock"],
					}),
					entity("cover.blind", "allowed", ["open_cover"]),
					entity("switch.heater", "confirm", ["turn_on"]),
					entity("sensor.temp", "read", []),
				],
			});
		},
	};
}

async function setup() {
	const calls: unknown[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher({ ha: () => plugin(calls) }),
	});
	core.plugins.add({
		instanceId: "ha",
		pluginId: "ha",
		entry: "x",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await vi.advanceTimersByTimeAsync(0);
	const pending = () =>
		core.state.get("notifications.confirmations") as PendingConfirmation[];
	return { core, calls, pending };
}

describe("entities.call (design 4.1)", () => {
	it("runs allowed actions from the UI and MQTT, routed with the provider's own id", async () => {
		const { core, calls } = await setup();
		expect(
			await core.invoke(
				"entities.call",
				{ entity: "ha/light.kitchen", action: "turn_on" },
				ui,
			),
		).toMatchObject({ status: "ok" });
		expect(
			await core.invoke(
				"entities.call",
				{
					entity: "ha/light.kitchen",
					action: "turn_off",
					data: { transition: 2 },
				},
				mqtt,
			),
		).toMatchObject({ status: "ok" });
		expect(calls).toEqual([
			{ entity: "light.kitchen", action: "turn_on", data: {} },
			{ entity: "light.kitchen", action: "turn_off", data: { transition: 2 } },
		]);
		core.stop();
	});

	it("refuses read-only entities, unknown actions and data naming entities", async () => {
		const { core, calls } = await setup();
		expect(
			await core.invoke(
				"entities.call",
				{ entity: "ha/sensor.temp", action: "turn_on" },
				ui,
			),
		).toMatchObject({ code: "read-only" });
		expect(
			await core.invoke(
				"entities.call",
				{ entity: "ha/light.kitchen", action: "explode" },
				ui,
			),
		).toMatchObject({ code: "unsupported-action" });
		expect(
			await core.invoke(
				"entities.call",
				{
					entity: "ha/light.kitchen",
					action: "turn_on",
					data: { entity_id: "lock.front" },
				},
				ui,
			),
		).toMatchObject({ code: "invalid-args" });
		expect(
			await core.invoke(
				"entities.call",
				{ entity: "ha/light.nope", action: "turn_on" },
				ui,
			),
		).toMatchObject({ code: "unknown-entity" });
		expect(calls).toEqual([]);
		core.stop();
	});

	it("holds MQTT requests for protected entities until confirmed on the device, whatever the provider says", async () => {
		const { core, calls, pending } = await setup();
		const cover = await core.invoke(
			"entities.call",
			{ entity: "ha/cover.blind", action: "open_cover" },
			mqtt,
		);
		expect(cover).toMatchObject({ status: "pending" });
		const heater = await core.invoke(
			"entities.call",
			{ entity: "ha/switch.heater", action: "turn_on" },
			mqtt,
		);
		expect(heater).toMatchObject({ status: "pending" });
		expect(calls).toEqual([]);
		// The UI is not held.
		await core.invoke(
			"entities.call",
			{ entity: "ha/cover.blind", action: "open_cover" },
			ui,
		);
		expect(calls).toHaveLength(1);
		const [first] = pending();
		await core.invoke(
			"confirmation.approve",
			{ requestId: first!.requestId },
			ui,
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(calls).toHaveLength(2);
		core.stop();
	});

	it("needs the settings PIN to unlock, from the UI and to approve", async () => {
		const { core, calls, pending } = await setup();
		// Without a PIN set, nothing is asked.
		expect(
			await core.invoke(
				"entities.call",
				{ entity: "ha/lock.front", action: "unlock" },
				ui,
			),
		).toMatchObject({ status: "ok" });
		await core.invoke("pin.set", { pin: "2468" }, ui);
		await core.invoke("pin.lock", {}, ui);
		expect(
			await core.invoke(
				"entities.call",
				{ entity: "ha/lock.front", action: "unlock" },
				ui,
			),
		).toMatchObject({ code: "pin-required" });
		expect(
			await core.invoke(
				"entities.call",
				{ entity: "ha/lock.front", action: "lock" },
				ui,
			),
		).toMatchObject({ status: "ok" });
		await core.invoke(
			"entities.call",
			{ entity: "ha/lock.front", action: "unlock" },
			mqtt,
		);
		const [request] = pending();
		expect(
			await core.invoke(
				"confirmation.approve",
				{ requestId: request!.requestId },
				ui,
			),
		).toMatchObject({ code: "pin-required" });
		await core.invoke("pin.unlock", { pin: "2468" }, ui);
		expect(
			await core.invoke(
				"confirmation.approve",
				{ requestId: request!.requestId },
				ui,
			),
		).toMatchObject({ status: "ok" });
		await vi.advanceTimersByTimeAsync(0);
		expect(
			calls.filter((c) => (c as { action: string }).action === "unlock"),
		).toHaveLength(2);
		core.stop();
	});
});
