/**
 * Entities and their access policy (docs/plugins/home-assistant.md, "Entity access policy" and
 * "Entity visibility"). Pure helpers: which entities are published, with what access, actions
 * and PIN-protected actions, and how an `entities.call` becomes a Home Assistant action.
 */
import {
	CONFIRM_FLOOR_DOMAINS,
	PluginError,
	type EntityAccess,
	type EntityInfo,
	type LightInfo,
} from "@skyhold/sdk";
import type { HaState } from "./mapping";

export interface EntitySettings {
	/** Entity ids or whole domains to publish; default: the controllable domains below. */
	include: string[];
	exclude: string[];
	/** Per-entity access overrides. */
	access: Record<string, EntityAccess>;
	/** Entities whose every action needs the settings PIN. */
	pin: string[];
}

/** Default access by domain (the table in the plugin document). */
const DEFAULT_ACCESS: Record<string, EntityAccess> = {
	light: "allowed",
	switch: "allowed",
	media_player: "allowed",
	lock: "confirm",
	alarm_control_panel: "confirm",
	cover: "confirm",
};

/** Actions offered per domain; Home Assistant validates their data. */
export const DOMAIN_ACTIONS: Record<string, string[]> = {
	light: ["turn_on", "turn_off", "toggle"],
	switch: ["turn_on", "turn_off", "toggle"],
	fan: ["turn_on", "turn_off", "toggle", "set_percentage"],
	media_player: [
		"turn_on",
		"turn_off",
		"media_play",
		"media_pause",
		"media_play_pause",
		"media_stop",
		"media_next_track",
		"media_previous_track",
		"volume_set",
		"volume_mute",
	],
	lock: ["lock", "unlock", "open"],
	alarm_control_panel: [
		"alarm_arm_home",
		"alarm_arm_away",
		"alarm_arm_night",
		"alarm_disarm",
	],
	cover: ["open_cover", "close_cover", "stop_cover", "set_cover_position"],
	climate: ["turn_on", "turn_off", "set_temperature", "set_hvac_mode"],
	scene: ["turn_on"],
};

/** Actions that reduce security need the PIN by default (when one is set). */
const PIN_BY_DEFAULT: Record<string, string[]> = {
	lock: ["unlock", "open"],
	alarm_control_panel: ["alarm_disarm"],
};

const DEFAULT_INCLUDE = Object.keys(DEFAULT_ACCESS);

/** Attributes that are useful to show and never sensitive. */
const SAFE_ATTRIBUTES = [
	"unit_of_measurement",
	"device_class",
	"brightness",
	"current_position",
	"current_temperature",
	"temperature",
	"hvac_action",
	"volume_level",
	"is_volume_muted",
	"media_title",
	"media_artist",
];

export interface RegistryEntry {
	entity_id: string;
	entity_category?: string | null;
	hidden_by?: string | null;
	disabled_by?: string | null;
	area_id?: string | null;
	device_id?: string | null;
	/** What its integration calls it. */
	original_name?: string | null;
}

/** The effective access: overrides apply, but never below confirmation for floor domains. */
export function accessFor(
	entity: string,
	settings: EntitySettings,
): EntityAccess {
	const domain = entity.split(".")[0]!;
	const wanted = settings.access[entity] ?? DEFAULT_ACCESS[domain] ?? "read";
	if (CONFIRM_FLOOR_DOMAINS.includes(domain) && wanted === "allowed")
		return "confirm";
	return wanted;
}

/** Visibility: included, not excluded, and not a diagnostic, config, hidden or disabled entity. */
export function visible(
	entity: string,
	settings: EntitySettings,
	registry?: RegistryEntry,
): boolean {
	const domain = entity.split(".")[0]!;
	const include = settings.include.length ? settings.include : DEFAULT_INCLUDE;
	if (!include.includes(entity) && !include.includes(domain)) return false;
	if (settings.exclude.includes(entity) || settings.exclude.includes(domain))
		return false;
	// Explicitly included entities show even when Home Assistant hides them.
	if (settings.include.includes(entity)) return true;
	return !(
		registry?.entity_category ||
		registry?.hidden_by ||
		registry?.disabled_by
	);
}

/**
 * Group members: Home Assistant light groups and Hue rooms list theirs in the `entity_id`
 * attribute.
 */
function membersOf(s: HaState): string[] | undefined {
	const m = s.attributes?.entity_id;
	return Array.isArray(m) && m.every((x) => typeof x === "string")
		? m.slice(0, 200)
		: undefined;
}

const COLOR_MODES = ["hs", "xy", "rgb", "rgbw", "rgbww"];
/** Every mode but these has a brightness (Home Assistant's light entity documentation). */
const UNDIMMABLE = ["onoff", "unknown"];

/** What a light supports, from its colour modes; none when it does not say. */
export function lightOf(s: HaState): LightInfo | undefined {
	const a = s.attributes ?? {};
	const modes = a.supported_color_modes;
	if (!Array.isArray(modes)) return undefined;
	const num = (v: unknown) =>
		typeof v === "number" && Number.isFinite(v) ? v : undefined;
	const clamp = (v: number, min: number, max: number) =>
		Math.min(max, Math.max(min, v));
	const brightness = num(a.brightness);
	const light: LightInfo = {
		dimmable: modes.some((m) => !UNDIMMABLE.includes(m)),
		color: modes.some((m) => COLOR_MODES.includes(m)),
	};
	if (brightness)
		light.brightness = clamp(Math.round((brightness / 255) * 100), 1, 100);
	if (modes.includes("color_temp")) {
		// Home Assistant's own defaults where a light gives no range.
		const min = clamp(num(a.min_color_temp_kelvin) ?? 2000, 500, 20_000);
		const max = clamp(num(a.max_color_temp_kelvin) ?? 6535, 500, 20_000);
		const value = num(a.color_temp_kelvin);
		if (min < max)
			light.temperature = {
				min,
				max,
				...(value ? { value: clamp(value, min, max) } : {}),
			};
	}
	const hs = Array.isArray(a.hs_color) ? a.hs_color.map(num) : [];
	if (hs[0] !== undefined && hs[1] !== undefined)
		light.shade = {
			hue: clamp(hs[0], 0, 360),
			saturation: clamp(hs[1], 0, 100),
		};
	return light;
}

export function entityInfos(
	states: Record<string, HaState | undefined>,
	settings: EntitySettings,
	registry: Map<string, RegistryEntry>,
	areas: Map<string, string>,
): EntityInfo[] {
	const areaOf = (id: string) => {
		const a = registry.get(id)?.area_id;
		return a && areas.has(a) ? areas.get(a)! : undefined;
	};
	// An entity without an area takes the area of the one room group that contains it, so a bulb
	// whose device has no area still shows in its room.
	const inherited = new Map<string, string | null>();
	for (const [id, s] of Object.entries(states)) {
		const area = areaOf(id);
		const members = s && area ? membersOf(s) : undefined;
		for (const m of members ?? []) {
			if (areaOf(m)) continue;
			const before = inherited.get(m);
			inherited.set(m, before === undefined || before === area ? area! : null);
		}
	}
	const out: EntityInfo[] = [];
	for (const [id, s] of Object.entries(states)) {
		if (!s || !visible(id, settings, registry.get(id))) continue;
		const domain = id.split(".")[0]!;
		const access = accessFor(id, settings);
		const attributes: Record<string, string | number | boolean | null> = {};
		for (const k of SAFE_ATTRIBUTES) {
			const v = s.attributes?.[k];
			if (v === null || ["string", "number", "boolean"].includes(typeof v))
				attributes[k] = v as string | number | boolean | null;
		}
		const pinActions = settings.pin.includes(id)
			? (DOMAIN_ACTIONS[domain] ?? [])
			: (PIN_BY_DEFAULT[domain] ?? []);
		const area = areaOf(id) ?? inherited.get(id) ?? undefined;
		const members = membersOf(s);
		const light = domain === "light" ? lightOf(s) : undefined;
		out.push({
			id,
			name: String(s.attributes?.friendly_name ?? id).slice(0, 80),
			domain,
			state: String(s.state).slice(0, 100),
			...(Object.keys(attributes).length ? { attributes } : {}),
			...(area ? { area } : {}),
			...(members ? { members } : {}),
			...(light ? { light } : {}),
			access,
			actions: access === "read" ? [] : (DOMAIN_ACTIONS[domain] ?? []),
			...(pinActions.length && access !== "read" ? { pinActions } : {}),
		});
		if (out.length >= 2000) break;
	}
	return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Check a routed `entities.call` against what was published, and name the action to call. */
export function actionFor(
	args: unknown,
	published: Map<string, EntityInfo>,
): {
	domain: string;
	service: string;
	entity: string;
	data: Record<string, unknown>;
} {
	const { entity, action, data } = args as {
		entity: string;
		action: string;
		data?: Record<string, unknown>;
	};
	const e = published.get(entity);
	if (!e) throw new PluginError("unknown-entity", "No such entity");
	if (e.access === "read" || !e.actions.includes(action))
		throw new PluginError("unsupported-action", "That entity cannot do that");
	const safe = { ...(data ?? {}) };
	delete safe.entity_id;
	delete safe.device_id;
	delete safe.area_id;
	return { domain: e.domain, service: action, entity, data: safe };
}

export function parseEntitySettings(raw: unknown): EntitySettings {
	const o = (raw && typeof raw === "object" ? raw : {}) as Record<
		string,
		unknown
	>;
	const ids = (v: unknown) =>
		Array.isArray(v)
			? v
					.map(String)
					.filter((s) => /^[a-z_]+(\.[a-z0-9_]+)?$/.test(s))
					.slice(0, 2000)
			: [];
	const access: Record<string, EntityAccess> = {};
	if (o.access && typeof o.access === "object")
		for (const [k, v] of Object.entries(o.access as Record<string, unknown>))
			if (["read", "allowed", "confirm"].includes(String(v)))
				access[k] = v as EntityAccess;
	return {
		include: ids(o.include),
		exclude: ids(o.exclude),
		access,
		pin: ids(o.pin),
	};
}
