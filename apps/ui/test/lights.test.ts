import { inProcessLauncher } from "@skyhold/core";
import type { EntityInfo, PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
	adjustable,
	adjustCalls,
	adjustTargets,
} from "../src/widgets/lights/adjust";
import { lightRooms } from "../src/widgets/lights/rooms";
import { mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const light = (
	id: string,
	name: string,
	state: string,
	extra: Partial<EntityInfo> = {},
): EntityInfo => ({
	id,
	name,
	domain: "light",
	state,
	access: "allowed",
	actions: ["turn_on", "turn_off", "toggle"],
	...extra,
});

const ENTITIES: EntityInfo[] = [
	light("light.kitchen", "Kitchen", "on", {
		area: "Kitchen",
		members: ["light.spot_1", "light.spot_2"],
	}),
	light("light.spot_1", "Spot 1", "on", {
		area: "Kitchen",
		light: { dimmable: true, color: false, brightness: 40 },
	}),
	light("light.spot_2", "Spot 2", "off", { area: "Kitchen" }),
	light("light.hob", "Hob", "unavailable", { area: "Kitchen" }),
	light("light.lamp", "Lamp", "off", { area: "Lounge" }),
	light("light.upstairs", "Upstairs", "off", { members: ["light.x"] }),
	light("light.porch", "Porch", "off"),
	{ ...light("switch.fan", "Fan", "on"), domain: "switch" },
];

describe("light rooms", () => {
	it("groups lights by area, switching a room through its group", () => {
		const { rooms, house } = lightRooms(ENTITIES, "en-GB");
		expect(rooms.map((r) => r.name)).toEqual(["Kitchen", "Lounge", null]);
		const kitchen = rooms[0]!;
		expect(kitchen.lights.map((l) => l.name)).toEqual([
			"Hob",
			"Spot 1",
			"Spot 2",
		]);
		// The unavailable hob is listed but not counted.
		expect([kitchen.on, kitchen.available]).toEqual([1, 2]);
		expect(kitchen.targets.map((t) => t.id)).toEqual(["light.kitchen"]);
		// Without a group, the room's switch acts on each light.
		expect(rooms[1]!.targets.map((t) => t.id)).toEqual(["light.lamp"]);
		expect(house.map((h) => h.name)).toEqual(["Upstairs"]);
	});
});

describe("multi-room groups", () => {
	const group = (id: string, state: string, members: string[]) =>
		light(id, id, state, { members });
	const bed = light("light.bed", "Bed", "on", { area: "Bedroom" });
	const desk = light("light.desk", "Desk", "off", { area: "Office" });

	it("lists members through nested groups, once each, counting unlisted ones", () => {
		const { house } = lightRooms(
			[
				bed,
				desk,
				group("light.up", "on", ["light.bed", "light.desk", "light.home"]),
				group("light.home", "on", ["light.up", "light.bed", "light.hidden"]),
			],
			"en-GB",
		);
		const home = house.find((h) => h.name === "light.home")!;
		expect(home.lights.map((l) => l.id)).toEqual(["light.bed", "light.desk"]);
		expect(home.unlisted).toBe(1);
	});

	it("is on when the group says so, and dims only its lit lights when all are known", () => {
		const one = (members: string[]) =>
			lightRooms([bed, desk, group("light.up", "on", members)], "en-GB")
				.house[0]!;
		const ids = (members: string[]) =>
			adjustTargets(one(members)).map((e) => e.id);
		expect(ids(["light.bed", "light.desk"])).toEqual(["light.bed"]);
		expect(ids(["light.bed", "light.desk", "light.x"])).toEqual(["light.up"]);
		expect(one(["light.desk"])).toMatchObject({ on: 1, available: 1 });
	});
});

describe("adjusting lights", () => {
	const color = light("light.a", "A", "on", {
		light: {
			dimmable: true,
			color: true,
			brightness: 80,
			temperature: { min: 2000, max: 6500 },
			shade: { hue: 240, saturation: 100 },
		},
	});
	const white = light("light.b", "B", "on", {
		light: {
			dimmable: true,
			color: false,
			brightness: 40,
			temperature: { min: 2700, max: 5000, value: 3000 },
		},
	});
	const plain = light("light.c", "C", "on");

	it("combines what the lights support and averages their brightness", () => {
		expect(adjustable([color, white, plain])).toMatchObject({
			dimmable: true,
			color: true,
			brightness: 60,
			temperature: { min: 2000, max: 6500, value: 3000 },
			tint: "hsl(240 100% 50%)",
		});
		expect(adjustable([plain])).toMatchObject({
			dimmable: false,
			color: false,
			temperature: null,
		});
		expect(adjustable([{ ...color, access: "read" }]).dimmable).toBe(false);
	});

	it("sends a change only to lights that support it, within their range", () => {
		const all = [color, white, plain];
		expect(adjustCalls(all, { temperature: 6000 })).toEqual([
			{
				entity: "light.a",
				action: "turn_on",
				data: { color_temp_kelvin: 6000 },
			},
			{
				entity: "light.b",
				action: "turn_on",
				data: { color_temp_kelvin: 5000 },
			},
		]);
		expect(adjustCalls(all, { hue: 10, saturation: 90 })).toEqual([
			{ entity: "light.a", action: "turn_on", data: { hs_color: [10, 90] } },
		]);
		expect(adjustCalls([white], { brightness: 0 })).toEqual([
			{ entity: "light.b", action: "turn_off" },
		]);
	});

	it("falls back to a room's lights when its group cannot be adjusted", () => {
		const room = (group: EntityInfo, lights: EntityInfo[]) =>
			lightRooms(
				[group, ...lights].map((e) => ({ ...e, area: "X" })),
				"en-GB",
			).rooms[0]!;
		const group = light("light.g", "G", "on", { members: ["light.a"] });
		const ids = (g: EntityInfo, lights: EntityInfo[]) =>
			adjustTargets(room(g, lights)).map((e) => e.id);
		expect(ids(group, [color, white])).toEqual(["light.a", "light.b"]);
		const able = { ...group, light: color.light! };
		expect(ids(able, [color, white])).toEqual(["light.g"]);
		expect(ids(able, [color, { ...white, state: "off" }])).toEqual(["light.a"]);
	});
});

function fakeLights(received: unknown[]): PluginDefinition {
	return {
		pluginId: "dev-lights",
		version: "0",
		provides: ["entities"],
		commands: {
			"entities.call": (args) => void received.push(args),
		},
		start(ctx) {
			ctx.publish("entities", {
				version: 1,
				entities: ENTITIES,
				updatedAt: "2026-01-01T08:00:00Z",
			});
		},
	};
}

describe("Lights widget", () => {
	it("turns a partly lit room off through its group, and a single light on", async () => {
		await import("../src/widgets/lights/LightsWidget.vue");
		const received: unknown[] = [];
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher({
				"dev-lights": () => fakeLights(received),
			}),
		});
		core.plugins.add({
			instanceId: "ha",
			pluginId: "dev-lights",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await settle();
		await core.invoke(
			"widget.open",
			{ type: "lights", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		const frame = () => wrapper.get('[data-widget-type="lights"]');
		expect(frame().text()).toContain("1 of 2 on");
		await frame().get('[role="switch"][aria-label="Kitchen"]').trigger("click");
		await settle();
		expect(received).toEqual([
			expect.objectContaining({ entity: "light.kitchen", action: "turn_off" }),
		]);
		await frame().get('button[aria-label="Adjust Kitchen"]').trigger("click");
		await settle();
		const spot2 = frame()
			.findAll('[role="switch"]')
			.find((b) => b.text().includes("Spot 2"))!;
		await spot2.trigger("click");
		await settle();
		expect(received.at(-1)).toMatchObject({
			entity: "light.spot_2",
			action: "turn_on",
		});
		// The partly lit room's slider dims only the light that is on.
		const slider = frame().get('input[aria-label="Brightness"]');
		expect((slider.element as HTMLInputElement).value).toBe("40");
		await slider.setValue("25");
		await slider.trigger("change");
		await settle();
		expect(received.at(-1)).toMatchObject({
			entity: "light.spot_1",
			action: "turn_on",
			data: { brightness_pct: 25 },
		});
		await frame().get('button[aria-label="All lights"]').trigger("click");
		expect(frame().find('button[aria-label="Adjust Kitchen"]').exists()).toBe(
			true,
		);
		await frame().get('button[aria-label="Adjust Upstairs"]').trigger("click");
		expect(frame().text()).toContain(
			"1 more light is in this group but not shown on this hub",
		);
		core.stop();
	});
});
