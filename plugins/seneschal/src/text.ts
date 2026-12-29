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

/** What the connection test says; the admin remote shows it as written. */
export const tested = (key: keyof typeof enGB.test, values?: Values) =>
	fill(enGB.test[key], values);

/** What Skyhold's own outcomes are called; the namespace keeps them apart from any other's. */
export const NAMESPACE = "skyhold";
export type OwnReply = keyof typeof enGB.replies;

/** The facts in each of Skyhold's own replies. */
const FACTS: Partial<Record<OwnReply, Record<string, "text">>> = {
	not_open: { app: "text" },
};

/** One of Skyhold's own outcomes, as a command that may give it declares it. */
export interface DeclaredOutcome {
	key: string;
	facts?: Record<string, "text">;
	lines: Record<string, string>;
}

export const ownKey = (reply: OwnReply) => `${NAMESPACE}.${reply}`;

/** With the whole text in each language, for a character without words of its own for it. */
export const declared = (reply: OwnReply): DeclaredOutcome => ({
	key: ownKey(reply),
	...(FACTS[reply] ? { facts: FACTS[reply] } : {}),
	lines: { en: enGB.replies[reply], de: deDE.replies[reply] },
});
