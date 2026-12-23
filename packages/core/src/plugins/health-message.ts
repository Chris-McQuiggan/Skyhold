/**
 * A plugin's health reasons as health messages (ADR-043). What a plugin sends is untrusted
 * (ADR-041): keys, params and text are checked and cut to size here. A reason that does not pass
 * is dropped, and the plugin's English reason is shown instead.
 */
import {
	HEALTH_KEY,
	MAX_HEALTH_REASONS,
	normaliseText,
	type HealthReason,
} from "@skyhold/sdk";
import {
	logTemplate,
	message,
	type HealthMessage,
} from "../services/health-text";

const PARAM_NAME = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

/**
 * The messages for a plugin's reasons, or undefined when none can be used. A shared `hub.` key
 * becomes the hub's own (`problems.service.…`) when the hub knows it; the plugin's own key is
 * `plugins.<pluginId>.health.<key>`, with the plugin's translations of it. Each keeps its English
 * text, which is shown where no locale has the key.
 */
export function pluginHealthMessages(
	pluginId: string,
	wire: unknown,
	locales?: Record<string, Record<string, unknown>>,
): HealthMessage[] | undefined {
	if (!Array.isArray(wire)) return;
	const out = wire
		.slice(0, MAX_HEALTH_REASONS)
		.map((r) => one(pluginId, r, locales));
	return out.length && out.every((m) => m)
		? (out as HealthMessage[])
		: undefined;
}

function one(
	pluginId: string,
	wire: unknown,
	locales?: Record<string, Record<string, unknown>>,
): HealthMessage | undefined {
	const r = wire as Partial<HealthReason> | null;
	if (!r || typeof r !== "object") return;
	if (typeof r.key !== "string" || !HEALTH_KEY.test(r.key)) return;
	if (typeof r.text !== "string") return;
	const text = normaliseText(r.text, "text", 200).trim();
	if (!text) return;
	const params: Record<string, string | number> = {};
	if (r.params && typeof r.params === "object")
		for (const [k, v] of Object.entries(r.params).slice(0, 8)) {
			if (!PARAM_NAME.test(k)) continue;
			if (typeof v === "number" && Number.isFinite(v)) params[k] = v;
			else if (typeof v === "string") params[k] = normaliseText(v, "text", 200);
		}
	const withParams = Object.keys(params).length ? params : undefined;
	if (r.key.startsWith("hub.")) {
		const key = `problems.service.${r.key.slice(4)}`;
		if (logTemplate(key, {}) === undefined) return;
		return { ...message(key, withParams), text };
	}
	const out: HealthMessage = {
		...message(`plugins.${pluginId}.health.${r.key}`, withParams),
		text,
	};
	const translations: Record<string, string> = {};
	for (const [locale, file] of Object.entries(locales ?? {})) {
		const own = r.key
			.split(".")
			.reduce<unknown>(
				(o, k) => (o as Record<string, unknown> | undefined)?.[k],
				(file as { health?: unknown }).health,
			);
		if (typeof own === "string")
			translations[locale] = normaliseText(own, "text", 300);
	}
	if (Object.keys(translations).length) out.translations = translations;
	return out;
}
