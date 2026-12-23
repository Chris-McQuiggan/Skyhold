/**
 * Health reasons a person can read in their language (ADR-043). A plugin sends a key with params
 * and the English text; the host shows the key in the reader's language where a locale has it
 * and the text everywhere else, and logs the text. A raised error is a reason too: its message
 * is the text, so a plugin that only throws still explains itself.
 *
 * Keys are the plugin's own, translated by `health.<key>` in its `locales/<tag>/plugin.json`, or
 * one of the hub's shared reasons below (`hub.…`), which the hub translates.
 */

/** A reason as it travels to the host (up to {@link MAX_HEALTH_REASONS} of them). */
export interface HealthReason {
	/** `^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*){0,3}$`; `hub.` for the hub's shared reasons. */
	key: string;
	/** Up to 8, each a string (200 characters at most) or a number, shown as written. */
	params?: Record<string, string | number>;
	/** English, filled in (200 characters at most): logged, and shown where no locale has the key. */
	text: string;
}

/** How many reasons one health report keeps; the rest are dropped. */
export const MAX_HEALTH_REASONS = 4;

export const HEALTH_KEY = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*){0,3}$/;

/** A reason in the plugin's own words: `key` is looked up as `health.<key>` in its locales. */
export function healthReason(
	key: string,
	text: string,
	params?: Record<string, string | number>,
): HealthReason {
	return params ? { key, text, params } : { key, text };
}

/** What a plugin signs in with, as the hub names it. */
export type CredentialKind = "apiKey" | "apiToken" | "accessToken";

const CREDENTIAL_TEXT: Record<CredentialKind, string> = {
	apiKey: "API key",
	apiToken: "API token",
	accessToken: "access token",
};

/**
 * The reasons most plugins share, which the hub translates. `service` is the product's name
 * (Immich, Home Assistant), shown as written.
 */
export const hubReasons = {
	/** The service did not answer. */
	unavailable: (service: string) =>
		healthReason("hub.unavailable", `${service} unavailable`, { service }),
	/** Lost the connection and trying again. */
	reconnecting: (service: string) =>
		healthReason("hub.reconnecting", `Reconnecting to ${service}`, {
			service,
		}),
	/** The service refused the key or token it was given. */
	rejected: (service: string, credential: CredentialKind) =>
		healthReason(
			`hub.rejected.${credential}`,
			`${service} rejected the ${CREDENTIAL_TEXT[credential]}`,
			{ service },
		),
	/** No key or token is set for the instance. */
	missing: (credential: CredentialKind) =>
		healthReason(
			`hub.missing.${credential}`,
			`No ${CREDENTIAL_TEXT[credential]} configured`,
		),
	/** The service runs a version this plugin does not support. */
	unsupportedVersion: (service: string, version: string, needed: string) =>
		healthReason(
			"hub.unsupportedVersion",
			`${service} ${version} is not supported; ${needed} or later is needed`,
			{ service, version, needed },
		),
	/** Its settings cannot be used; `detail` is shown as written. */
	settings: (detail: string) =>
		healthReason("hub.settings", `Settings: ${detail}`, { detail }),
};

/** What `ctx.health` takes as why. */
export type HealthWhy = string | Error | HealthReason | HealthReason[];

/**
 * The English text and the keyed reasons in what a plugin passes: reasons as they are, an error
 * (its own `health` reason if it has one, else its message as the text alone), or text alone.
 */
export function toHealthReasons(why: HealthWhy): {
	text: string;
	reasons: HealthReason[];
} {
	if (typeof why === "string") return { text: why, reasons: [] };
	if (why instanceof Error) {
		const own = (why as Error & { health?: unknown }).health;
		return isHealthReason(own)
			? { text: own.text, reasons: [own] }
			: { text: why.message, reasons: [] };
	}
	const reasons = (Array.isArray(why) ? why : [why])
		.filter(isHealthReason)
		.slice(0, MAX_HEALTH_REASONS);
	return { text: reasons.map((r) => r.text).join("; "), reasons };
}

function isHealthReason(value: unknown): value is HealthReason {
	const r = value as HealthReason | null;
	return (
		!!r &&
		typeof r === "object" &&
		typeof r.key === "string" &&
		typeof r.text === "string"
	);
}
