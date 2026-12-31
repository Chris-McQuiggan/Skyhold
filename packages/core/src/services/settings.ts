/**
 * Core settings that clients may read and the UI may change (design 8 i18n, theming).
 * Published at `settings`. Credentials and the settings PIN never live here.
 */

import { LOG_LEVELS, type LogLevel } from "../log";
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { EventBus } from "../events";
import {
	MOUNTING_LIMITS,
	type ReachZones,
	type RecordedMounting,
} from "../layout/zones";
import type { StateTree } from "../state";
import type { JsonSchema } from "../schema";
import { MAX_PINNED_APPS, SKIP_LENGTHS } from "./settings-limits";
import {
	AUDIO_PROCESSING_SCHEMA,
	type AudioProcessing,
	audioProcessingOf,
	DEFAULT_AUDIO_PROCESSING,
} from "./audio-processing";
import {
	CONFIGURED_WIDGETS_SCHEMA,
	type StoredConfiguredWidget,
} from "../widgets/configured";
import {
	TIMER_SOURCE_SCHEMA,
	timerSourceOf,
	type TimerSourceSetting,
} from "./timer-source";
import {
	SPECIAL_THEME_SCHEMA,
	type SpecialTheme,
	specialThemeOf,
	YEARLY_SPECIAL_THEMES_SCHEMA,
	type YearlySpecialTheme,
	yearlySpecialThemesOf,
} from "./special-themes";

export type Theme = "light" | "dark" | "auto";

/** Media is turned down while a voice assistant listens or speaks, or not heard at all. */
export const ASSISTANT_MEDIA = ["lowered", "muted"] as const;
export type AssistantMedia = (typeof ASSISTANT_MEDIA)[number];

export interface Settings {
	/** BCP 47 locale for UI strings, dates and the keyboard layout. */
	locale: string;
	/** IANA time zone. */
	timeZone: string;
	theme: Theme;
	/**
	 * A special theme over the theme, on for a range of days; null for none. High contrast wins
	 * over it. Only the admin remote changes it.
	 */
	specialTheme: SpecialTheme | null;
	/**
	 * Special themes every year around an occasion; one set for now or a range wins over them.
	 * Only the admin remote changes them.
	 */
	specialThemeYearly: YearlySpecialTheme[];
	highContrast: boolean;
	reducedMotion: boolean;
	/**
	 * Apps always in the dock, by configured widget id, in order (at most `MAX_PINNED_APPS`). A
	 * type's default configured widget has the type's id. Every app is also in Apps, so one left out of the dock is still reachable. A pinned
	 * app that is not set up is kept here but not shown.
	 */
	pinnedApps: string[];
	/**
	 * The order of the Apps menu, by configured widget id. Empty is the default order (defaults
	 * first in catalog order). Apps not named follow in the default order; ids that are no longer
	 * configured are ignored, so an app that comes back has its place.
	 */
	appOrder: string[];
	/**
	 * Configured widgets (ADR-029): the owner's additions, and changes to the default ones. The
	 * full list is published at `settings.widgets`.
	 */
	widgets: StoredConfiguredWidget[];
	/**
	 * Plugin configured widget templates already applied, as `<instanceId>/<key>`, so a widget
	 * the owner removed does not come back. Kept by the core; not part of `settings.update`.
	 */
	widgetTemplatesApplied: string[];
	/**
	 * Show apps that are not set up (no provider, or not built yet) in the dock and Apps, marked
	 * as such. Off by default: they are hidden.
	 */
	showUnavailableApps: boolean;
	/** Timer quick-start presets in minutes (design 4.5). */
	timerPresetsMin: number[];
	/** Reach zone boundaries: from the mounting height, or set by hand (design 8, ADR-024). */
	reachZones: ReachZones;
	/** The panel's height above the floor and own height, from setup; null for the defaults. */
	mounting: RecordedMounting | null;
	/** First-time setup is finished; false only on a new hub (design 7.4). */
	setupDone: boolean;
	/** Skip back and forward for spoken word, in seconds (ADR-030). */
	skipBackSec: number;
	skipForwardSec: number;
	/** The timer alarm sound: `default` (the bundled tone) or a file from the sounds folder. */
	timerSound: string;
	/** Where timers are kept (ADR-049, `timer-source.ts`). Only the admin remote changes it. */
	timerSource: TimerSourceSetting;
	/**
	 * The boost and limiter for the hub's own media sound (`audio-processing.ts`). Only the admin
	 * remote changes it.
	 */
	audioProcessing: AudioProcessing;
	/**
	 * How long, in minutes, paused media still takes play and pause commands that name no player
	 * (MQTT, Home Assistant). After that only its own app and Now playing resume it. Only the admin
	 * remote changes it.
	 */
	remoteResumeMin: number;
	/**
	 * The least severe log entries kept, in the log and the journal (design 9). Warnings by
	 * default; Info or Debug while looking into a problem. Only the admin remote changes it.
	 */
	logLevel: LogLevel;
	/**
	 * Where notification cards and the doorbell open, as a percentage of the screen from the top;
	 * null for the default, just above the dock in the shared zone (design 4.4). Higher places may
	 * be out of a child's reach, which an admin may want. Cards never cover the dock or leave the
	 * screen: when they would, they move up.
	 */
	noticeTopPct: number | null;
	/**
	 * Whether Home Assistant's Now playing sensor, over MQTT, gives the title of what plays, or
	 * only that something plays. Only the admin remote changes it.
	 */
	mqttNowPlayingTitles: boolean;
	/**
	 * Whether the panel shows what a voice assistant heard and what it says (ADR-047). While it
	 * does not, assistants are told not to send it. Only the admin remote changes it.
	 */
	assistantWords: boolean;
	/**
	 * What media does while a voice assistant listens or speaks (ADR-048). Only the admin remote
	 * changes it.
	 */
	assistantMedia: AssistantMedia;
}

/**
 * The range of `remoteResumeMin`: at least a doorbell interruption (ten minutes), so the call
 * card can still resume; at most the two hours after which Now playing lets paused media go.
 */
export const REMOTE_RESUME_LIMITS = { min: 15, max: 120 } as const;

/** The time zone used when the host has none configured. */
export const FALLBACK_TIME_ZONE = "Europe/London";

/**
 * Zones a host reports when no zone is configured: ICU's unknown zone, and UTC, which is what an
 * unconfigured Linux image (for example a fresh Raspberry Pi OS or Debian install) and most
 * containers report. A household that really wants UTC chooses it in settings.
 */
const UNCONFIGURED_ZONES = new Set([
	"Etc/Unknown",
	"UTC",
	"Etc/UTC",
	"Etc/UCT",
	"UCT",
	"Etc/Universal",
	"Universal",
	"Etc/Zulu",
	"Zulu",
	"Etc/GMT",
	"GMT",
]);

/**
 * The host's own IANA time zone, or `fallback` when the host reports none, an unconfigured
 * zone or one this runtime does not know. `detect` is for tests; by default the zone is read
 * from `Intl`, which follows `TZ` or the system zone.
 */
export function localTimeZone(
	fallback: string = FALLBACK_TIME_ZONE,
	detect: () => string | undefined = detectTimeZone,
): string {
	const detected = detect();
	if (!detected || UNCONFIGURED_ZONES.has(detected) || !isTimeZone(detected))
		return fallback;
	return detected;
}

function detectTimeZone(): string | undefined {
	try {
		return new Intl.DateTimeFormat().resolvedOptions().timeZone;
	} catch {
		return undefined;
	}
}

export const DEFAULT_SETTINGS: Settings = {
	locale: "en-GB",
	timeZone: localTimeZone(),
	theme: "auto",
	specialTheme: null,
	specialThemeYearly: [],
	highContrast: false,
	reducedMotion: false,
	pinnedApps: ["recipes", "draw"],
	appOrder: [],
	widgets: [],
	widgetTemplatesApplied: [],
	showUnavailableApps: false,
	timerPresetsMin: [1, 3, 5, 10, 15],
	reachZones: { mode: "mounting" },
	mounting: null,
	setupDone: true,
	timerSound: "default",
	timerSource: { use: "automatic" },
	skipBackSec: 10,
	skipForwardSec: 30,
	audioProcessing: DEFAULT_AUDIO_PROCESSING,
	remoteResumeMin: 60,
	logLevel: "warn",
	noticeTopPct: null,
	mqttNowPlayingTitles: true,
	assistantWords: true,
	assistantMedia: "lowered",
};

export { MAX_PINNED_APPS, SKIP_LENGTHS } from "./settings-limits";

/** The most apps `appOrder` names: well above the stored configured widgets and the catalog. */
export const MAX_ORDERED_APPS = 256;

/** Locales with shipped UI strings. The renderer owns the message files. */
export const SUPPORTED_LOCALES = ["en-GB", "de-DE"] as const;

function isTimeZone(value: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

/** Checks a settings change that another service owns the meaning of; throws CommandError. */
export type SettingsValidator = (
	next: Settings,
	patch: Partial<Settings>,
) => void;

const PATCH_PROPERTIES: Record<string, JsonSchema> = {
	locale: { type: "string", enum: [...SUPPORTED_LOCALES] },
	timeZone: { type: "string", minLength: 1, maxLength: 64 },
	theme: { type: "string", enum: ["light", "dark", "auto"] },
	specialTheme: SPECIAL_THEME_SCHEMA,
	specialThemeYearly: YEARLY_SPECIAL_THEMES_SCHEMA,
	timerSound: {
		type: "string",
		minLength: 1,
		maxLength: 200,
		pattern: "^[^/\\\\]+$",
	},
	timerSource: TIMER_SOURCE_SCHEMA,
	highContrast: { type: "boolean" },
	reducedMotion: { type: "boolean" },
	pinnedApps: {
		type: "array",
		maxItems: MAX_PINNED_APPS,
		items: { type: "string", minLength: 1, maxLength: 64 },
	},
	appOrder: {
		type: "array",
		maxItems: MAX_ORDERED_APPS,
		items: { type: "string", minLength: 1, maxLength: 64 },
	},
	showUnavailableApps: { type: "boolean" },
	widgets: CONFIGURED_WIDGETS_SCHEMA,
	audioProcessing: AUDIO_PROCESSING_SCHEMA,
	remoteResumeMin: {
		type: "integer",
		minimum: REMOTE_RESUME_LIMITS.min,
		maximum: REMOTE_RESUME_LIMITS.max,
	},
	logLevel: { type: "string", enum: [...LOG_LEVELS] },
	mqttNowPlayingTitles: { type: "boolean" },
	assistantWords: { type: "boolean" },
	assistantMedia: { type: "string", enum: [...ASSISTANT_MEDIA] },
	noticeTopPct: {
		oneOf: [{ type: "null" }, { type: "integer", minimum: 0, maximum: 100 }],
	},
	reachZones: {
		type: "object",
		additionalProperties: false,
		required: ["mode"],
		properties: {
			mode: { type: "string", enum: ["mounting", "custom"] },
			stretchBottomPx: { type: "integer", minimum: 0, maximum: 4096 },
			adultBottomPx: { type: "integer", minimum: 0, maximum: 4096 },
			canvasHeightPx: { type: "integer", minimum: 1, maximum: 4096 },
		},
	},
	mounting: {
		oneOf: [
			{ type: "null" },
			{
				type: "object",
				additionalProperties: false,
				required: ["topEdgeCm", "activeHeightCm"],
				properties: {
					topEdgeCm: {
						type: "integer",
						minimum: MOUNTING_LIMITS.topEdgeCm.min,
						maximum: MOUNTING_LIMITS.topEdgeCm.max,
					},
					activeHeightCm: {
						type: "integer",
						minimum: MOUNTING_LIMITS.activeHeightCm.min,
						maximum: MOUNTING_LIMITS.activeHeightCm.max,
					},
				},
			},
		],
	},
	setupDone: { type: "boolean" },
	skipBackSec: { type: "integer", enum: [...SKIP_LENGTHS] },
	skipForwardSec: { type: "integer", enum: [...SKIP_LENGTHS] },
	timerPresetsMin: {
		type: "array",
		minItems: 1,
		maxItems: 8,
		items: { type: "integer", minimum: 1, maximum: 1440 },
	},
};

/**
 * A settings change from the admin remote (ADR-031), which also sets up configured widgets and
 * their sources (ADR-029).
 */
export const SETTINGS_PATCH_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: PATCH_PROPERTIES,
};

/** Settings only the admin remote changes. */
const ADMIN_ONLY_SETTINGS: ReadonlySet<string> = new Set([
	"widgets",
	"specialTheme",
	"specialThemeYearly",
	"audioProcessing",
	"remoteResumeMin",
	"logLevel",
	"mqttNowPlayingTitles",
	"assistantWords",
	"assistantMedia",
	"timerSource",
]);

/**
 * Arguments of the `settings.update` command. Configured widgets and their sources are not here:
 * only the admin remote sets them up (ADR-029), so the panel cannot widen what a
 * children's app shows. Nor is the sound processing: the admin tunes it for the room.
 */
export const PANEL_SETTINGS_PATCH_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: Object.fromEntries(
		Object.entries(PATCH_PROPERTIES).filter(
			([key]) => !ADMIN_ONLY_SETTINGS.has(key),
		),
	),
};

export class SettingsService {
	private current: Settings;
	private onChange: ((settings: Settings) => void) | null = null;
	private readonly validators: SettingsValidator[] = [];

	constructor(
		private readonly state: StateTree,
		private readonly events: EventBus,
		initial: Partial<Settings> = {},
	) {
		this.current = { ...DEFAULT_SETTINGS, ...initial };
		this.publish();
	}

	get(): Settings {
		return this.current;
	}

	addValidator(validator: SettingsValidator): void {
		this.validators.push(validator);
	}

	setPersistence(onChange: (settings: Settings) => void): void {
		this.onChange = onChange;
	}

	restore(saved: Partial<Settings>): void {
		// Only known keys.
		const known = Object.fromEntries(
			Object.entries(saved).filter(([key]) => key in DEFAULT_SETTINGS),
		);
		const next = { ...DEFAULT_SETTINGS, ...known };
		this.current = {
			...next,
			// From a file: anything but ids would stop Apps from showing.
			appOrder: Array.isArray(next.appOrder)
				? [...new Set(next.appOrder.filter((id) => typeof id === "string"))]
				: [],
			audioProcessing: audioProcessingOf(next.audioProcessing),
			remoteResumeMin:
				Number.isInteger(next.remoteResumeMin) &&
				next.remoteResumeMin >= REMOTE_RESUME_LIMITS.min &&
				next.remoteResumeMin <= REMOTE_RESUME_LIMITS.max
					? next.remoteResumeMin
					: DEFAULT_SETTINGS.remoteResumeMin,
			mqttNowPlayingTitles: next.mqttNowPlayingTitles !== false,
			assistantWords: next.assistantWords !== false,
			assistantMedia: next.assistantMedia === "muted" ? "muted" : "lowered",
			timerSource:
				timerSourceOf(next.timerSource) ?? DEFAULT_SETTINGS.timerSource,
			specialTheme: specialThemeOf(next.specialTheme),
			specialThemeYearly: yearlySpecialThemesOf(next.specialThemeYearly),
			noticeTopPct:
				Number.isInteger(next.noticeTopPct) &&
				(next.noticeTopPct as number) >= 0 &&
				(next.noticeTopPct as number) <= 100
					? next.noticeTopPct
					: null,
			logLevel: LOG_LEVELS.includes(next.logLevel)
				? next.logLevel
				: DEFAULT_SETTINGS.logLevel,
		};
		this.publish();
	}

	/** A hub with nothing saved yet: setup is offered until it is finished. */
	markNew(): void {
		this.current = { ...this.current, setupDone: false };
		this.publish();
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<Partial<Settings>, Settings>({
			commandId: "settings.update",
			// UI-only: not in the v1 exposure table. The settings PIN gates it (services/pin.ts).
			exposure: ["ui"],
			args: PANEL_SETTINGS_PATCH_SCHEMA,
			handler: (patch) => this.update(patch),
		});
	}

	update(patch: Partial<Settings>): Settings {
		if (patch.timeZone !== undefined && !isTimeZone(patch.timeZone)) {
			throw new CommandError("invalid-time-zone", "Unknown time zone");
		}
		if (
			patch.appOrder &&
			new Set(patch.appOrder).size !== patch.appOrder.length
		)
			throw new CommandError("invalid-app-order", "An app is listed twice");
		const reach = patch.reachZones as Record<string, unknown> | undefined;
		if (
			reach?.mode === "custom" &&
			(typeof reach.stretchBottomPx !== "number" ||
				typeof reach.adultBottomPx !== "number")
		)
			throw new CommandError(
				"invalid-zones",
				"Custom zones need both boundaries",
			);
		const look = patch.specialTheme;
		if (look?.from && look.to && look.from > look.to)
			throw new CommandError(
				"invalid-special-theme",
				"The special theme ends before it starts",
			);
		if (reach?.mode === "mounting")
			patch = { ...patch, reachZones: { mode: "mounting" } };
		if (patch.timerSource) {
			const timerSource = timerSourceOf(patch.timerSource);
			if (!timerSource)
				throw new CommandError("invalid-timer-source", "Which list is missing");
			patch = { ...patch, timerSource };
		}
		const next = { ...this.current, ...patch };
		for (const validate of this.validators) validate(next, patch);
		this.current = next;
		this.publish();
		this.onChange?.(this.current);
		this.events.emit("settings.changed", { keys: Object.keys(patch) });
		return this.current;
	}

	private publish(): void {
		this.state.set("settings.core", this.current);
	}
}
