/**
 * Doorbell notifications and camera stills (docs/plugins/home-assistant.md, "Doorbell
 * notifications" and "Doorbell camera fast path"). Pure helpers; `main.ts` wires them to the
 * WebSocket subscription, the camera proxy and the SDK.
 */
import type { CameraInfo } from "@skyhold/sdk";
import type { HaState } from "./mapping";

export interface DoorbellConfig {
	/** An `event.*` entity (each new event rings) or a `binary_sensor.*` (off to on rings). */
	entity: string;
	/** Notification key; give the same key to the MQTT route so the core deduplicates. */
	key?: string;
	title?: string;
	/** Camera entities, fastest-starting first; the first one's still is shown at once. */
	cameras: string[];
}

const IGNORED = new Set(["unavailable", "unknown", ""]);

/** Whether a state change is a ring. The first state seen never is. */
export function rang(
	entity: string,
	previous: HaState | undefined,
	next: HaState | undefined,
): boolean {
	if (!previous || !next || IGNORED.has(next.state)) return false;
	if (entity.startsWith("event.")) return next.state !== previous.state;
	if (entity.startsWith("binary_sensor."))
		return previous.state === "off" && next.state === "on";
	return false;
}

/**
 * Tells rings apart over a connection. An event entity's state is the time of its last event, and
 * comes back unchanged after the device or Home Assistant was unavailable, so it is compared with
 * the last time seen, not with `unavailable`: that is an old ring, not a new one.
 */
export class RingWatch {
	private readonly last = new Map<string, HaState>();

	rang(entity: string, next: HaState | undefined): boolean {
		const before = this.last.get(entity);
		if (!next) return false;
		const keep =
			entity.startsWith("event.") &&
			// `unknown` is an event entity that has never had an event: the next is its first.
			(next.state === "unavailable" || (next.state === "unknown" && !!before));
		if (keep) return false;
		this.last.set(entity, next);
		return rang(entity, before, next);
	}
}

/** The `notify.raise` request for a ring (design 4.4: interrupt, camera content, 2 min downgrade). */
export function doorbellNotification(
	config: DoorbellConfig,
	instanceId: string,
	name: string | undefined,
) {
	const camera = config.cameras[0];
	return {
		key: config.key ?? `doorbell:${config.entity}`,
		urgency: "interrupt" as const,
		title: (config.title ?? name ?? "Doorbell").slice(0, 80),
		...(camera
			? { content: { kind: "camera" as const, ref: `${instanceId}/${camera}` } }
			: {}),
		interruptPolicy: {
			pauseMedia: true,
			resumeOnDismiss: true,
			downgradeAfterMs: 120_000,
		},
	};
}

/** `camera.front_door` → `camera.front_door:still`. */
export const stillRef = (entity: string) => `${entity}:still`;

/** The same still, scaled down by Home Assistant to about 960 by 540. */
export const smallStillRef = (entity: string) => `${entity}:small`;

export function parseStillRef(
	ref: string,
): { entity: string; small: boolean } | null {
	const m = /^(camera\.[a-z0-9_]+):(still|small)$/.exec(ref);
	return m ? { entity: m[1]!, small: m[2] === "small" } : null;
}

/** Quality suffixes of entities that show one camera's view, lowest first (Reolink's names). */
const QUALITIES = ["fluent", "balanced", "clear"];

/** `camera.front_door_clear` is the view `camera.front_door`, quality 2; -1 without a suffix. */
function variantOf(entity: string): { view: string; quality: number } {
	const m = /^(.+)_([a-z]+)$/.exec(entity);
	const quality = m ? QUALITIES.indexOf(m[2]!) : -1;
	return { view: quality >= 0 ? m![1]! : entity, quality };
}

/** The friendly name without the quality, where the entity id and the name both end with it. */
function cameraName(entity: string, state: HaState | undefined): string {
	const name = String(state?.attributes?.friendly_name ?? entity);
	const { quality } = variantOf(entity);
	const suffix = quality >= 0 ? ` ${QUALITIES[quality]}` : "";
	return (
		suffix && name.toLowerCase().endsWith(suffix)
			? name.slice(0, -suffix.length).trim() || name
			: name
	).slice(0, 60);
}

/**
 * The cameras to publish, with availability and the stream types Home Assistant reports.
 * Entities of one view in several qualities are one camera. It has the id and still of its
 * lowest quality, and the still of its highest as `stillHigh`. A doorbell's first camera
 * (`leads`) always keeps its own id and still, because the doorbell's notification names it.
 */
export function cameraInfos(
	entities: string[],
	states: Record<string, HaState | undefined>,
	leads: string[] = [],
): CameraInfo[] {
	const views = new Map<string, string[]>();
	for (const entity of new Set(entities)) {
		const { view } = variantOf(entity);
		views.set(view, [...(views.get(view) ?? []), entity]);
	}
	const up = (entity: string) => {
		const state = states[entity];
		return !!state && !IGNORED.has(state.state);
	};
	return [...views.values()].flatMap((members) => {
		const sorted = members.toSorted(
			(a, b) => variantOf(a).quality - variantOf(b).quality,
		);
		const named = sorted.filter((e) => leads.includes(e));
		const ids = named.length ? named : [sorted[0]!];
		return ids.map((id, n) => {
			// Two doorbells naming two qualities of a view: the first one has the others.
			const own =
				n === 0 ? sorted.filter((e) => e === id || !ids.includes(e)) : [id];
			const best = own.findLast(up);
			const still = up(id) ? id : (own.find(up) ?? id);
			const better =
				!!best && variantOf(best).quality > variantOf(still).quality;
			const type = states[id]?.attributes?.frontend_stream_type;
			return {
				id,
				name: cameraName(id, states[id]),
				available: !!best,
				still: stillRef(still),
				stillSmall: smallStillRef(still),
				...(better ? { stillHigh: stillRef(best) } : {}),
				...(type === "web_rtc"
					? { streams: ["webrtc" as const] }
					: type === "hls"
						? { streams: ["hls" as const] }
						: {}),
			};
		});
	});
}
