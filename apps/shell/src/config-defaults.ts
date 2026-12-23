/**
 * The values the hub uses for host settings that config.jsonc leaves out, or that it ignores as
 * invalid (ADR-042). The hub reads them where it applies each setting, and the configuration
 * problems print them (`CONFIG_FALLBACKS` in config.ts), so a default changes in one place only.
 * Defaults the core owns (display power, notification timeouts, web views, MQTT topics and
 * alarms) stay in the core and are read from there.
 */
export const DEFAULT_UPDATE_REPOSITORY = "Chris-McQuiggan/Skyhold";

export const HOST_DEFAULTS = {
	experimental: false,
	/** A plugin instance's memory warning, as a percentage of its limit (ADR-035). */
	pluginMemoryWarnPercent: 80,
	updates: {
		repository: DEFAULT_UPDATE_REPOSITORY,
		/** No hour: a verified update waits to be installed by hand. */
		quietHour: null,
	},
	wifi: { security: "wpa", hidden: false },
	credentials: { allowPlaintext: false },
	mqtt: { homeAssistantDiscovery: true },
} as const;
