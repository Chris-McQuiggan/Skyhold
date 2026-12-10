/**
 * Reading capability data in widgets (design 5.3). Widgets bind to a capability, never to a
 * plugin. When the provider is degraded the data is last-known, and widgets show its age
 * (design 9).
 *
 * Inside a widget frame, the widget's configured widget may map a capability to plugin instances
 * (ADR-029). The core resolves the mapping and publishes it at `widgets.sources.<widgetId>`; the
 * widget then reads that instance's entry at `plugins.byInstance`, and queries carry its widget
 * id so the core answers from the same source. Widget code never chooses the source.
 */
import type { CapabilityDataMap } from "@skyhold/sdk";
import { computed, inject, type ComputedRef } from "vue";
import { useClient, useCoreState } from "./bridge/useCore";
import { WIDGET_CONTEXT } from "./widgets/context";

interface Entry<T> {
	provider: string;
	data: T;
	stale: boolean;
	updatedAt: number;
}

/**
 * The instances the current widget's mapped capabilities resolve to, by capability; empty
 * outside a widget frame and for capabilities on the core default.
 */
export function useWidgetSources(): ComputedRef<Record<string, string[]>> {
	const widgetId = inject(WIDGET_CONTEXT, null)?.instance.value.id;
	const sources = useCoreState<Record<string, string[]>>(
		widgetId ? `widgets.sources.${widgetId}` : "widgets.sources.-",
		{},
	);
	return computed(() => (widgetId ? sources.value : {}));
}

/** Every provider's own entry, by instance id and capability (ADR-029). */
export function useInstanceEntries(): Readonly<{
	value: Record<string, Record<string, Entry<unknown>>>;
}> {
	return useCoreState<Record<string, Record<string, Entry<unknown>>>>(
		"plugins.byInstance",
		{},
	);
}

/**
 * One instance's entry for a capability. State paths split on dots, so `spoken.library` is
 * stored as `byInstance[id].spoken.library`, not under a key with a dot in it.
 */
export function instanceEntry<T = unknown>(
	byInstance: Record<string, unknown>,
	instanceId: string,
	capability: string,
): Entry<T> | undefined {
	let at: unknown = byInstance[instanceId];
	for (const part of capability.split(".")) {
		if (!at || typeof at !== "object") return undefined;
		at = (at as Record<string, unknown>)[part];
	}
	return (at as Entry<T> | undefined) ?? undefined;
}

/** Ask for on-demand provider data (ADR-020) as the current widget, so its mapping applies. */
export function useCapabilityQuery() {
	const client = useClient();
	const widgetId = inject(WIDGET_CONTEXT, null)?.instance.value.id;
	return <R>(capability: string, query: string, params?: unknown) =>
		client.query<R>(capability, query, params, widgetId);
}

export interface CapabilityView<T> {
	/** The provider instance the data is from: the widget's own source, or the default. */
	provider: ComputedRef<string | null>;
	data: ComputedRef<T | null>;
	stale: ComputedRef<boolean>;
	updatedAt: ComputedRef<number | null>;
}

export function useCapability<K extends keyof CapabilityDataMap>(
	capability: K,
): CapabilityView<CapabilityDataMap[K]> {
	const selected = useCoreState<Entry<CapabilityDataMap[K]> | null>(
		`plugins.capabilities.${capability}`,
		null,
	);
	const sources = useWidgetSources();
	const byInstance = useInstanceEntries();
	const entry = computed(() => {
		const mapped = sources.value[capability];
		if (!mapped) return selected.value;
		// Mapped: the resolved instance only, never the default (ADR-029). None: unavailable.
		const first = mapped[0];
		return first
			? (instanceEntry<CapabilityDataMap[K]>(
					byInstance.value,
					first,
					capability,
				) ?? null)
			: null;
	});
	return {
		data: computed(() => entry.value?.data ?? null),
		provider: computed(() => entry.value?.provider ?? null),
		stale: computed(() => entry.value?.stale === true),
		updatedAt: computed(() => entry.value?.updatedAt ?? null),
	};
}

/** "12 minutes ago" in the locale, for last-known data. */
export function formatAge(
	updatedAt: number,
	nowMs: number,
	locale: string,
): string {
	const minutes = Math.round((updatedAt - nowMs) / 60_000);
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	return Math.abs(minutes) < 60
		? rtf.format(minutes, "minute")
		: rtf.format(Math.round(minutes / 60), "hour");
}

export const WEATHER_ICON: Record<string, string> = {
	clear: "sun",
	"partly-cloudy": "partly",
	cloudy: "cloud",
	fog: "fog",
	rain: "rain",
	"heavy-rain": "rain",
	snow: "snow",
	sleet: "snow",
	hail: "snow",
	thunder: "thunder",
	wind: "wind",
	unknown: "cloud",
};
