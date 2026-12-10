/**
 * Home Assistant MQTT discovery (design 6): one device with a small entity set, using
 * device-based discovery (`<prefix>/device/<object_id>/config` with `cmps`), as recommended by
 * the Home Assistant MQTT documentation.
 *
 * Entities: sensors for active timers, the active widget and now playing, a display switch, a
 * volume number, Wake and Dismiss notification buttons, and a notify entity. The volume is the
 * hub's Media volume (ADR-036), always known; not the master volume, Alarms or Notifications.
 * Media-player behaviour comes from the DLNA renderer, not MQTT.
 *
 * Switches and buttons send plain payloads, so they publish to adapter topics under
 * `skyhold/<id>/ha/`, which map onto commands that are already exposed to MQTT. They pass the
 * same registry checks as `cmd/`.
 */

import type { ActiveNotification } from "../services/notifications";
import type { StateTree } from "../state";

export interface HaSummary {
	timers: number;
	widget: string;
	display: "ON" | "OFF";
	/**
	 * What the hub plays itself, "idle" when nothing; just "playing" when the admin keeps titles
	 * off the broker (settings `mqttNowPlayingTitles`).
	 */
	playing: string;
	/** The hub's Media volume, 0 to 100 (ADR-036); null before the core has published it. */
	volume: number | null;
}

/** Home Assistant refuses a longer state. */
const MAX_STATE = 255;

export function haSummary(state: StateTree): HaSummary {
	const timers = state.get("timers.items") ?? {};
	const session = state.get("media.session");
	const media = state.get("settings.audio")?.volumes?.media;
	const instances = state.get("widgets.instances");
	const open = Object.values(instances ?? {})
		.filter((w) => w.status === "open" && !w.element)
		.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
	return {
		timers: Object.values(timers).filter((t) => t.state !== "finished").length,
		widget: open[0]?.type ?? "none",
		display: state.get("display")?.power === "off" ? "OFF" : "ON",
		playing: session?.active
			? (
					(state.get("settings.core").mqttNowPlayingTitles !== false &&
						session.title) ||
					"playing"
				).slice(0, MAX_STATE)
			: "idle",
		volume: typeof media === "number" ? media : null,
	};
}

/** State paths whose changes can change the summary. */
export const HA_SUMMARY_SOURCES = [
	"timers.items",
	"widgets.instances",
	"display",
	"media.session",
	"settings.audio",
	"settings.core.mqttNowPlayingTitles",
];

export function discoveryTopic(prefix: string, instanceId: string): string {
	return `${prefix}/device/skyhold_${instanceId}/config`;
}

export function discoveryPayload(
	instanceId: string,
	root: string,
	version: string,
): Record<string, unknown> {
	const id = `skyhold_${instanceId}`;
	const summary = `${root}/ha/state`;
	return {
		dev: {
			ids: [id],
			name: `Skyhold ${instanceId}`,
			mf: "Skyhold",
			mdl: "Skyhold",
			sw: version,
		},
		o: { name: "Skyhold", sw: version },
		avty_t: `${root}/status`,
		qos: 1,
		cmps: {
			timers: {
				p: "sensor",
				name: "Active timers",
				uniq_id: `${id}_timers`,
				stat_t: summary,
				val_tpl: "{{ value_json.timers }}",
				state_class: "measurement",
				icon: "mdi:timer-outline",
			},
			widget: {
				p: "sensor",
				name: "Active widget",
				uniq_id: `${id}_widget`,
				stat_t: summary,
				val_tpl: "{{ value_json.widget }}",
				icon: "mdi:widgets-outline",
			},
			display: {
				p: "switch",
				name: "Display",
				uniq_id: `${id}_display`,
				stat_t: summary,
				val_tpl: "{{ value_json.display }}",
				cmd_t: `${root}/ha/display/set`,
				icon: "mdi:monitor",
			},
			playing: {
				p: "sensor",
				name: "Now playing",
				uniq_id: `${id}_playing`,
				stat_t: summary,
				val_tpl: "{{ value_json.playing }}",
				icon: "mdi:music",
			},
			volume: {
				p: "number",
				name: "Volume",
				uniq_id: `${id}_volume`,
				stat_t: summary,
				val_tpl: "{{ value_json.volume }}",
				cmd_t: `${root}/ha/volume/set`,
				min: 0,
				max: 100,
				step: 1,
				unit_of_meas: "%",
				icon: "mdi:volume-high",
			},
			wake: {
				p: "button",
				name: "Wake",
				uniq_id: `${id}_wake`,
				cmd_t: `${root}/ha/wake/press`,
				icon: "mdi:monitor-eye",
			},
			dismiss: {
				p: "button",
				name: "Dismiss notification",
				uniq_id: `${id}_dismiss`,
				cmd_t: `${root}/ha/dismiss/press`,
				icon: "mdi:bell-off-outline",
			},
			notify: {
				p: "notify",
				name: "Notify",
				uniq_id: `${id}_notify`,
				cmd_t: `${root}/notify`,
				// Plain notices only: MQTT alarms and interrupts need an identified client (ADR-018).
				cmd_tpl: '{"urgency":"notice","title":{{ value[:80] | tojson }}}',
			},
		},
	};
}

/**
 * Map a message on an adapter topic (`ha/<entity>/<action>`) to a command, or null if the
 * topic or payload is not recognised.
 */
export function haCommand(
	entity: string,
	action: string,
	payload: string,
	state: StateTree,
): { commandId: string; args: Record<string, unknown> } | null {
	if (entity === "display" && action === "set") {
		if (payload === "ON") return { commandId: "display.wake", args: {} };
		if (payload === "OFF") return { commandId: "display.sleep", args: {} };
		return null;
	}
	if (entity === "volume" && action === "set") {
		const level = /^\d{1,3}(\.0+)?$/.test(payload) ? Number(payload) : NaN;
		// The hub's Media volume, the only one MQTT may set (ADR-036).
		return level <= 100
			? { commandId: "audio.volume", args: { level, category: "media" } }
			: null;
	}
	if (entity === "wake" && action === "press")
		return { commandId: "display.wake", args: {} };
	if (entity === "dismiss" && action === "press") {
		const p = state.get("notifications.presented");
		const current: ActiveNotification | null | undefined =
			p?.interrupt ?? p?.alarm ?? p?.notices[0];
		return current
			? { commandId: "notify.dismiss", args: { id: current.id } }
			: null;
	}
	return null;
}
