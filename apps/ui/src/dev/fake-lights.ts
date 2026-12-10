/**
 * A fake `entities` provider with lights, for the browser development harness. It applies
 * `entities.call` to its lights as a real provider would.
 */
import {
	PluginError,
	type EntityInfo,
	type LightInfo,
	type LightTurnOnData,
	type PluginContext,
	type PluginDefinition,
} from "@skyhold/sdk";

const white = { min: 2200, max: 6500 };
const DIM: LightInfo = { dimmable: true, color: false };
const WHITE: LightInfo = { ...DIM, temperature: white };
const COLOR: LightInfo = { ...WHITE, color: true };

export function fakeLightsPlugin(): PluginDefinition {
	const light = (
		name: string,
		area: string | undefined,
		state: string,
		info?: LightInfo,
		members?: string[],
	): EntityInfo => ({
		id: `light.${name.toLowerCase().replaceAll(" ", "_")}`,
		name,
		domain: "light",
		state,
		...(area ? { area } : {}),
		...(members ? { members } : {}),
		...(info ? { light: { ...info } } : {}),
		access: "allowed",
		actions: ["turn_on", "turn_off", "toggle"],
	});
	const lights: EntityInfo[] = [
		light("Downstairs", undefined, "on", COLOR, [
			"light.bookcase_lamp",
			"light.tv_strip",
			"light.kitchen_ceiling",
		]),
		light("Bookcase lamp", "Living Room", "on", {
			...WHITE,
			brightness: 60,
			temperature: { ...white, value: 2700 },
			shade: { hue: 28, saturation: 65 },
		}),
		light("TV strip", "Living Room", "on", {
			...COLOR,
			brightness: 40,
			shade: { hue: 260, saturation: 70 },
		}),
		light("Reading lamp", "Living Room", "off", DIM),
		light("Corner lamp", "Living Room", "unavailable"),
		light("Kitchen ceiling", "Kitchen", "on", { ...DIM, brightness: 80 }),
		light("Kitchen island", "Kitchen", "on", { ...DIM, brightness: 80 }),
		light("Bedroom light", "Bedroom", "off", COLOR),
		light("Hallway light", "Hallway", "on"),
		light("Office light", "Office", "on", {
			...COLOR,
			brightness: 70,
			shade: { hue: 190, saturation: 60 },
		}),
		light("Garden floodlight", "Front Garden", "off"),
		light("Hobby light", "Hobby Room", "unavailable"),
	];
	let ctx: PluginContext;
	const publish = () =>
		ctx.publish("entities", {
			version: 1,
			entities: structuredClone(lights),
			updatedAt: new Date().toISOString(),
		});
	const apply = (e: EntityInfo, on: boolean, data: LightTurnOnData) => {
		if (e.state === "unavailable") return;
		e.state = on ? "on" : "off";
		const l = e.light;
		if (!l || !on) return;
		if (l.dimmable) l.brightness = data.brightness_pct ?? l.brightness ?? 100;
		if (data.color_temp_kelvin && l.temperature) {
			l.temperature.value = data.color_temp_kelvin;
			const cool =
				(data.color_temp_kelvin - white.min) / (white.max - white.min);
			l.shade = { hue: 28, saturation: Math.round(70 * (1 - cool)) };
		}
		if (data.hs_color && l.color) {
			delete l.temperature?.value;
			l.shade = { hue: data.hs_color[0], saturation: data.hs_color[1] };
		}
	};
	return {
		pluginId: "dev-lights",
		version: "0",
		provides: ["entities"],
		commands: {
			"entities.call": (args) => {
				const { entity, action, data } = args as {
					entity: string;
					action: string;
					data?: LightTurnOnData;
				};
				const e = lights.find((l) => l.id === entity);
				if (!e) throw new PluginError("unknown-entity", "No such entity");
				const on =
					action === "toggle" ? e.state !== "on" : action === "turn_on";
				for (const l of [e, ...lights.filter((m) => e.members?.includes(m.id))])
					apply(l, on, data ?? {});
				publish();
			},
		},
		start(c) {
			ctx = c;
			publish();
		},
	};
}
