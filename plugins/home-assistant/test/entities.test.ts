import { acceptCapabilityData, checkEntitiesState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import {
	accessFor,
	actionFor,
	entityInfos,
	lightOf,
	parseEntitySettings,
	visible,
} from "../src/entities";
import type { HaState } from "../src/mapping";

const s = (
	id: string,
	state = "off",
	attributes: Record<string, unknown> = {},
): HaState => ({
	entity_id: id,
	state,
	attributes,
	last_changed: "x",
});
const defaults = parseEntitySettings({});

describe("entity access policy", () => {
	it("follows the default table and never drops confirmation for locks, alarms and covers", () => {
		expect(accessFor("light.kitchen", defaults)).toBe("allowed");
		expect(accessFor("lock.front", defaults)).toBe("confirm");
		expect(accessFor("sensor.temp", defaults)).toBe("read");
		const overrides = parseEntitySettings({
			access: {
				"lock.front": "allowed",
				"light.porch": "read",
				"switch.heater": "confirm",
				"fan.x": "bogus",
			},
		});
		expect(accessFor("lock.front", overrides)).toBe("confirm");
		expect(accessFor("light.porch", overrides)).toBe("read");
		expect(accessFor("switch.heater", overrides)).toBe("confirm");
		expect(accessFor("fan.x", overrides)).toBe("read");
	});

	it("publishes controllable domains, hiding diagnostic, config, hidden and disabled entities", () => {
		expect(visible("light.kitchen", defaults)).toBe(true);
		expect(visible("sensor.temp", defaults)).toBe(false);
		expect(
			visible("light.debug", defaults, {
				entity_id: "light.debug",
				entity_category: "diagnostic",
			}),
		).toBe(false);
		expect(
			visible("switch.x", defaults, {
				entity_id: "switch.x",
				hidden_by: "user",
			}),
		).toBe(false);
		const custom = parseEntitySettings({
			include: ["sensor.temp", "light"],
			exclude: ["light.garage"],
		});
		expect(visible("sensor.temp", custom)).toBe(true);
		expect(visible("light.garage", custom)).toBe(false);
		expect(visible("switch.x", custom)).toBe(false);
	});

	it("builds entity infos with safe attributes, areas and PIN actions", () => {
		const infos = entityInfos(
			{
				"light.kitchen": s("light.kitchen", "on", {
					friendly_name: "Kitchen",
					brightness: 200,
					secret_token: "x",
				}),
				"lock.front": s("lock.front", "locked", {
					friendly_name: "Front door",
				}),
				"sensor.temp": s("sensor.temp", "21"),
			},
			defaults,
			new Map([
				["light.kitchen", { entity_id: "light.kitchen", area_id: "kitchen" }],
			]),
			new Map([["kitchen", "Kitchen"]]),
		);
		expect(infos).toEqual([
			{
				id: "light.kitchen",
				name: "Kitchen",
				domain: "light",
				state: "on",
				attributes: { brightness: 200 },
				area: "Kitchen",
				access: "allowed",
				actions: ["turn_on", "turn_off", "toggle"],
			},
			{
				id: "lock.front",
				name: "Front door",
				domain: "lock",
				state: "locked",
				access: "confirm",
				actions: ["lock", "unlock", "open"],
				pinActions: ["unlock", "open"],
			},
		]);
		expect(
			checkEntitiesState({
				version: 1,
				entities: infos,
				updatedAt: "2026-01-01T08:00:00Z",
			}),
		).toBeNull();
	});

	it("publishes group members, and gives a bulb without an area its room group's area", () => {
		const infos = entityInfos(
			{
				"light.kitchen": s("light.kitchen", "on", {
					entity_id: ["light.spot_1", "light.spot_2"],
				}),
				"light.home": s("light.home", "on", {
					entity_id: ["light.spot_1", "light.lamp"],
				}),
				"light.spot_1": s("light.spot_1"),
				"light.spot_2": s("light.spot_2"),
				"light.lamp": s("light.lamp"),
				"light.lounge": s("light.lounge", "off", {
					entity_id: ["light.lamp"],
				}),
			},
			defaults,
			new Map([
				["light.kitchen", { entity_id: "light.kitchen", area_id: "kitchen" }],
				["light.spot_2", { entity_id: "light.spot_2", area_id: "kitchen" }],
				["light.lounge", { entity_id: "light.lounge", area_id: "lounge" }],
			]),
			new Map([
				["kitchen", "Kitchen"],
				["lounge", "Lounge"],
			]),
		);
		const by = Object.fromEntries(infos.map((e) => [e.id, e]));
		expect(by["light.kitchen"]!.members).toEqual([
			"light.spot_1",
			"light.spot_2",
		]);
		// From its room group; the area-less "Home" group does not count.
		expect(by["light.spot_1"]!.area).toBe("Kitchen");
		expect(by["light.lamp"]!.area).toBe("Lounge");
		expect(by["light.home"]!.area).toBeUndefined();
		expect(
			checkEntitiesState({
				version: 1,
				entities: infos,
				updatedAt: "2026-01-01T08:00:00Z",
			}),
		).toBeNull();
	});

	it("describes what a light supports from its colour modes", () => {
		const light = (attributes: Record<string, unknown>) =>
			lightOf(s("light.x", "on", attributes));
		expect(light({})).toBeUndefined();
		expect(light({ supported_color_modes: ["onoff"] })).toEqual({
			dimmable: false,
			color: false,
		});
		const full = {
			supported_color_modes: ["color_temp", "xy"],
			brightness: 1,
			color_temp_kelvin: 2700,
			min_color_temp_kelvin: 2202,
			max_color_temp_kelvin: 6535,
			hs_color: [28.3, 65.2],
		};
		expect(light(full)).toEqual({
			dimmable: true,
			color: true,
			brightness: 1,
			temperature: { min: 2202, max: 6535, value: 2700 },
			shade: { hue: 28.3, saturation: 65.2 },
		});
		// Off: Home Assistant sends nulls.
		expect(
			light({
				...full,
				brightness: null,
				color_temp_kelvin: null,
				hs_color: null,
			}),
		).toEqual({
			dimmable: true,
			color: true,
			temperature: { min: 2202, max: 6535 },
		});
		const infos = entityInfos(
			{ "light.x": s("light.x", "on", full) },
			defaults,
			new Map(),
			new Map(),
		);
		const state = {
			version: 1,
			entities: infos,
			updatedAt: "2026-01-01T08:00:00Z",
		};
		expect(checkEntitiesState(state)).toBeNull();
		// An out-of-range optional value is dropped, not the whole update (ADR-041).
		infos[0]!.light!.brightness = 300;
		expect(acceptCapabilityData("entities", state)).toMatchObject({
			ok: true,
			dropped: ["/entities/0/light/brightness"],
		});
	});

	it("maps a call to a Home Assistant action, refusing anything not published", () => {
		const published = new Map(
			entityInfos(
				{ "light.kitchen": s("light.kitchen") },
				defaults,
				new Map(),
				new Map(),
			).map((e) => [e.id, e]),
		);
		expect(
			actionFor(
				{
					entity: "light.kitchen",
					action: "turn_on",
					data: { brightness: 10, entity_id: "lock.front" },
				},
				published,
			),
		).toEqual({
			domain: "light",
			service: "turn_on",
			entity: "light.kitchen",
			data: { brightness: 10 },
		});
		expect(() =>
			actionFor({ entity: "lock.front", action: "unlock" }, published),
		).toThrow(/No such entity/);
		expect(() =>
			actionFor({ entity: "light.kitchen", action: "unlock" }, published),
		).toThrow(/cannot do that/);
	});
});
