/**
 * The shape of config.jsonc (design 5.2, admin remote design "Configuration reference"), as types
 * only: the admin console reads and edits it too. Its schema, checks and defaults are in
 * config.ts, admin/config.ts and display-power.ts.
 */

export interface DisplayPowerSection {
	/**
	 * Turn the display off after this many minutes without activity, or false for never. Default:
	 * 5 when presence counts and a presence provider is available, otherwise 20.
	 */
	offAfterMinutes?: number | false;
	/** What keeps the display on and wakes it. Default both. */
	activity?: Array<"presence" | "touch">;
	/**
	 * Dim after this many minutes without activity, or false for never. Default: a minute
	 * before the display turns off, or 10 when it never does.
	 */
	dimAfterMinutes?: number | false;
	/** Brightness while dimmed, percent (default 30). */
	dimBrightness?: number;
	/**
	 * Seconds after the display turns on during which touches are ignored, 0 to 10 (default 2.5;
	 * 0 for none). Panels light up a while after their touch controller answers, by model.
	 */
	wakeGuardSeconds?: number;
}

/**
 * A timeout with its unit: a whole number followed by `s` (seconds), `m` (minutes) or `h` (hours),
 * such as `"30s"`, `"10m"` or `"2h"`, from 1 second to 24 hours; or false to never time out.
 */
export type TimeoutSetting = string | false;

/** The `notifications` section (ADR-038). */
export interface NotificationsSection {
	/**
	 * How long each urgency shows before it times out into the notification center, in any order.
	 * A field left out uses its default: 5s, 5m, 10m and 10m.
	 */
	timeouts?: {
		info?: TimeoutSetting;
		notice?: TimeoutSetting;
		alarm?: TimeoutSetting;
		/** Counted from the ring, through an interrupt's downgrade to a notice. */
		interrupt?: TimeoutSetting;
	};
	/** How alarms sound until someone dismisses them (ADR-044). */
	alarms?: {
		/** How long one rings before it goes quiet. False, the default: until dismissed. */
		ringFor?: TimeoutSetting;
		/** How long it is quiet before it rings again (default 5m), or false for never. */
		ringAgainAfter?: TimeoutSetting;
	};
	/** What the notification center keeps (ADR-044). */
	center?: {
		/** Ended interrupts, such as the doorbell. Default true. */
		interrupts?: boolean;
	};
}

export interface AdminSection {
	enabled?: boolean;
	port?: number;
	allowFrom?: string[];
	allowPublic?: boolean;
	username?: string;
	initialPasswordFromEnv?: string;
	sessionIdleMinutes?: number;
	tls?: "self-signed" | "off" | { certFile: string; keyFile: string };
	proxy?: {
		trusted: string[];
		publicOrigin: string;
		only?: boolean;
	} | null;
	healthz?: boolean;
}

export interface HostConfig {
	instanceId?: string;
	/**
	 * Show experimental features (default false). Plugins marked experimental in their manifest
	 * are started by the hub and shown in the admin remote only while this is on.
	 */
	experimental?: boolean;
	/** The admin remote (ADR-031). Off until an initial password is in the environment. */
	admin?: AdminSection;
	/** Skyhold updates (ADR-026). The token is a credential (`hub:updates` / `token`). */
	updates?: {
		/** `owner/repository` on GitHub. */
		repository?: string;
		/** Check once a day: by default in an installed package, never when run from source. */
		check?: boolean;
		/** Download and install an update automatically in this hour (0-23, local time); off by default. */
		quietHour?: number | null;
	};
	/** When the display dims and turns off, and what counts as activity (design 4.7). */
	displayPower?: DisplayPowerSection;
	/** How long notifications show by urgency (design 4.4, ADR-038). */
	notifications?: NotificationsSection;
	/**
	 * The guest Wi-Fi network the panel shows as a QR code (design 7.4). Its password is a
	 * credential (`hub:wifi` / `password`), never here.
	 */
	wifi?: {
		ssid: string;
		/** `wpa` (WPA2 or WPA3 personal, the default) or `open` (no password). */
		security?: "wpa" | "open";
		/** The network does not broadcast its name. */
		hidden?: boolean;
	};
	/** Credential store (ADR-014). */
	credentials?: {
		/** Store credentials unencrypted when no key store exists; counts as the acknowledgement. */
		allowPlaintext?: boolean;
	};
	/** Live web views at once (design 4.2). Default 3. */
	webViews?: number;
	mqtt?: {
		url: string;
		username?: string;
		/** Broker usernames allowed to raise alarm and interrupt notifications (ADR-018). */
		alarmAllowlist?: string[];
		/** Allow alarms and interrupts from unidentified clients too (ADR-018). Default false. */
		allowUnidentifiedAlarms?: boolean;
		homeAssistantDiscovery?: boolean;
		/** First part of every topic (design 6). Default `skyhold`. */
		baseTopic?: string;
		/** Home Assistant's discovery prefix. Default `homeassistant`. */
		discoveryPrefix?: string;
	};
	/**
	 * Where a plugin instance's memory warning is when its manifest gives only a limit, as a
	 * percentage of the limit (ADR-035). Default 80.
	 */
	pluginMemoryWarnPercent?: number;
	/** Plugin instances (design 5.2). Secrets are named by environment variable, never stored. */
	plugins?: PluginEntry[];
}

/** A plugin instance in config.jsonc. */
export interface PluginEntry {
	instanceId: string;
	plugin: string;
	settings?: Record<string, unknown>;
	/** Setting name to an environment variable that supplies it, e.g. { "url": "HA_URL" }. */
	settingsFromEnv?: Record<string, string>;
	/** Credential name to the environment variable that holds it, e.g. { "token": "HA_TOKEN" }. */
	credentialsFromEnv?: Record<string, string>;
	/** Core commands this instance may request (explicit host grants). */
	grants?: string[];
	enabled?: boolean;
	/** An account limited for children (ADR-029): never a default source. */
	restricted?: boolean;
	/** Overrides the manifest's memory figures for this instance, in MB (ADR-035). */
	memory?: { limitMb?: number; warnMb?: number };
	/** Level adjustment for the sound it plays on the hub, 25 to 200 percent (ADR-036). */
	level?: number;
}
