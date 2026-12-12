/** Per-instance settings for the Home Assistant plugin (see docs/plugins/home-assistant.md). */

import {
	TRANSIT_SEVERITY,
	trimTrailingSlashes,
	type TransitLineState,
} from "@skyhold/sdk";
import { parseEntitySettings, type EntitySettings } from "./entities";
import { TRANSIT_SOURCE_IDS } from "./transit";

export interface HaSettings {
	/** Base URL of Home Assistant, for example `http://homeassistant.local:8123`. */
	url: string;
	/** `weather.*` entity for weather.current and weather.forecast. */
	weather?: string;
	/** `calendar.*` entities, with an optional display name. */
	calendars: Array<{ entity: string; name?: string }>;
	/** Entities whose `on` or `home` state means someone is present (for example a kitchen PIR). */
	presence: string[];
	/** Travel-time sensors in minutes, with an optional sensor giving the usual time. */
	travel: Array<{ name: string; entity: string; usualEntity?: string }>;
	/**
	 * Line status sensors for transit.status (one sensor per line), with an optional display
	 * name and colour. `source` names a built-in wording map (see transit.ts), detected from the
	 * entity id when absent; `states` adds or replaces wording for this line.
	 */
	transit: Array<{
		entity: string;
		name?: string;
		colour?: string;
		source?: string;
		states?: Record<string, TransitLineState>;
	}>;
	/** `todo.*` entities shown as lists (design 8.4), with an optional display name. */
	todo: Array<{ entity: string; name?: string }>;
	/** Entities published to `entities`, their access overrides and PIN entities. */
	entities: EntitySettings;
	/** Camera entities to publish in `camera.stream` (doorbell cameras are added). */
	cameras: string[];
	/** Doorbell sources that may raise an interrupt (needs the `notify.raise:interrupt` grant). */
	doorbells: Array<{
		entity: string;
		key?: string;
		title?: string;
		cameras: string[];
	}>;
	/** Days of calendar events to provide after today (month view needs about two months). */
	calendarDays: number;
	/** Days before today, so the week and month views can show the past part of the period. */
	calendarPastDays: number;
}

const ENTITY = /^[a-z_]+\.[a-z0-9_]+$/;

export function parseSettings(raw: Record<string, unknown>): HaSettings {
	const url = String(raw.url ?? "");
	if (!/^https?:\/\/[^\s]+$/.test(url))
		throw new Error("settings.url must be an http(s) URL");
	const entity = (v: unknown, domain?: string) => {
		const s = String(v ?? "");
		if (!ENTITY.test(s) || (domain && !s.startsWith(`${domain}.`)))
			throw new Error(`Invalid entity id ${s}`);
		return s;
	};
	const list = <T>(v: unknown, map: (x: unknown) => T): T[] =>
		Array.isArray(v) ? v.map(map) : [];
	return {
		url: trimTrailingSlashes(url),
		...(raw.weather ? { weather: entity(raw.weather, "weather") } : {}),
		calendars: list(raw.calendars, (c) =>
			typeof c === "string"
				? { entity: entity(c, "calendar") }
				: {
						entity: entity((c as { entity?: unknown }).entity, "calendar"),
						...((c as { name?: unknown }).name
							? { name: String((c as { name: unknown }).name).slice(0, 40) }
							: {}),
					},
		),
		presence: list(raw.presence, (p) => entity(p)),
		travel: list(raw.travel, (t) => {
			const o = t as {
				name?: unknown;
				entity?: unknown;
				usualEntity?: unknown;
			};
			return {
				name: String(o.name ?? "").slice(0, 40),
				entity: entity(o.entity, "sensor"),
				...(o.usualEntity
					? { usualEntity: entity(o.usualEntity, "sensor") }
					: {}),
			};
		}),
		transit: list(raw.transit, (l) => {
			if (typeof l === "string") return { entity: entity(l, "sensor") };
			const o = l as {
				entity?: unknown;
				name?: unknown;
				colour?: unknown;
				source?: unknown;
				states?: unknown;
			};
			if (o.colour !== undefined && !/^#[0-9a-f]{6}$/i.test(String(o.colour)))
				throw new Error(`Invalid colour ${String(o.colour)}; use #rrggbb`);
			if (
				o.source !== undefined &&
				!TRANSIT_SOURCE_IDS.includes(String(o.source))
			)
				throw new Error(
					`Unknown transit source ${String(o.source)}; use one of ${TRANSIT_SOURCE_IDS.join(", ")}`,
				);
			return {
				entity: entity(o.entity, "sensor"),
				...(o.name ? { name: String(o.name).slice(0, 40) } : {}),
				...(o.colour ? { colour: String(o.colour).toLowerCase() } : {}),
				...(o.source !== undefined ? { source: String(o.source) } : {}),
				...(o.states !== undefined ? { states: transitStates(o.states) } : {}),
			};
		}),
		todo: list(raw.todo, (c) =>
			typeof c === "string"
				? { entity: entity(c, "todo") }
				: {
						entity: entity((c as { entity?: unknown }).entity, "todo"),
						...((c as { name?: unknown }).name
							? { name: String((c as { name: unknown }).name).slice(0, 40) }
							: {}),
					},
		),
		entities: parseEntitySettings(raw.entities),
		cameras: list(raw.cameras, (c) => entity(c, "camera")),
		doorbells: list(raw.doorbells, (d) => {
			const o = d as {
				entity?: unknown;
				key?: unknown;
				title?: unknown;
				cameras?: unknown;
			};
			const source = entity(o.entity);
			if (!/^(event|binary_sensor)\./.test(source))
				throw new Error(
					`Doorbell ${source} must be an event or binary_sensor entity`,
				);
			return {
				entity: source,
				...(o.key ? { key: String(o.key).slice(0, 64) } : {}),
				...(o.title ? { title: String(o.title).slice(0, 80) } : {}),
				cameras: list(o.cameras, (c) => entity(c, "camera")),
			};
		}),
		calendarDays: Math.min(
			120,
			Math.max(1, Number(raw.calendarDays ?? 62) || 62),
		),
		calendarPastDays: Math.min(
			62,
			Math.max(0, Number(raw.calendarPastDays ?? 35) || 0),
		),
	};
}

/** A line's own wording map: wording (any case) to a neutral transit state. */
function transitStates(raw: unknown): Record<string, TransitLineState> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		throw new Error("transit states must be an object of wording to status");
	const out: Record<string, TransitLineState> = {};
	for (const [wording, status] of Object.entries(raw)) {
		if (!TRANSIT_SEVERITY.includes(status as TransitLineState))
			throw new Error(
				`Invalid transit status ${String(status)} for "${wording}"; use one of ${TRANSIT_SEVERITY.join(", ")}`,
			);
		const key = wording.trim().toLowerCase();
		if (key) out[key] = status as TransitLineState;
	}
	return out;
}
