/**
 * The plugin's own words, from its locale files: why its health is not ok, and the replies that
 * only Skyhold has to give. For all others Seneschal's characters have words of their own.
 */
import { healthReason, type HealthReason } from "@skyhold/sdk";
import deDE from "../locales/de-DE/plugin.json";
import enGB from "../locales/en-GB/plugin.json";

type Values = Record<string, string | number>;

const fill = (template: string, values: Values = {}) =>
	template.replace(/\{(\w+)\}/g, (all, name: string) =>
		name in values ? String(values[name]) : all,
	);

export type ReasonKey = keyof typeof enGB.health;

/** Why its health is not ok; the hub shows it in the reader's language (ADR-043). */
export const reason = (key: ReasonKey, values?: Values): HealthReason =>
	healthReason(key, fill(enGB.health[key], values), values);

/** What the plugin's page in the admin remote is told, which it shows as written. */
export const forAdmin = (key: keyof typeof enGB.admin, values?: Values) =>
	fill(enGB.admin[key], values);

/** What Skyhold's own outcomes are called; the namespace keeps them apart from any other's. */
export const NAMESPACE = "skyhold";
export type OwnReply = keyof typeof enGB.replies;

export const ownKey = (reply: OwnReply) => `${NAMESPACE}.${reply}`;

/**
 * Skyhold's own outcomes, as each command declares them: the whole text in each language, for a
 * character without words of its own for one, and the facts to fill in, each of which is a name.
 */
export const OWN_REPLIES = (Object.keys(enGB.replies) as OwnReply[]).map(
	(reply) => ({
		key: ownKey(reply),
		facts: Object.fromEntries(
			[...enGB.replies[reply].matchAll(/\{(\w+)\}/g)].map(([, fact]) => [
				fact!,
				"text",
			]),
		),
		lines: { en: enGB.replies[reply], de: deDE.replies[reply] },
	}),
);
