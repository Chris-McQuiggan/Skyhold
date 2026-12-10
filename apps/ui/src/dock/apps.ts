import type { ConfiguredWidget, WidgetInstance } from "@skyhold/core";
import { computed, type ComputedRef } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState } from "../bridge/useCore";
import { useSettings } from "../settings";

/** An app on offer: a configured widget (ADR-029), and whether it is set up (`widgets.available`). */
export type OfferedApp = ConfiguredWidget & { setUp: boolean };

/** Every configured widget that can be opened, hidden ones included, as the core publishes them. */
export function useConfiguredWidgets(): ComputedRef<ConfiguredWidget[]> {
	const all = useCoreState<Record<string, ConfiguredWidget>>(
		"settings.widgets",
		{},
	);
	return computed(() => Object.values(all.value).filter((w) => !w.glanceOnly));
}

/** An app's name: the one the owner gave it, else its type's. */
export function useAppName(): (
	app: Pick<ConfiguredWidget, "name" | "type">,
) => string {
	const { t } = useI18n();
	return (app) => app.name ?? t(`widgets.${app.type}`);
}

/** The configured widget an app instance was opened from (its type's own before ADR-029). */
export const configuredOf = (w: WidgetInstance): string =>
	w.configured ?? w.type;

/** Whether an app is on screen, or kept in the background to resume (ADR-029). */
export type AppStatus = "open" | "kept" | null;

/**
 * An app's status from its open or kept widgets (resume is per configured widget, ADR-029): the
 * dock and Apps mark each app with it alike.
 */
export function useAppStatus(): (app: string) => AppStatus {
	const instances = useCoreState<Record<string, WidgetInstance>>(
		"widgets.instances",
		{},
	);
	return (app) => {
		const matches = Object.values(instances.value).filter(
			(w) => !w.element && configuredOf(w) === app,
		);
		if (matches.some((w) => w.status === "open")) return "open";
		if (matches.some((w) => w.status === "kept")) return "kept";
		return null;
	};
}

/**
 * The apps on offer, defaults first in catalog order, then the owner's and plugins' own: those
 * that are set up, or every one while the `showUnavailableApps` setting is on (the rest marked
 * not set up). Hidden apps are never offered. `pinned` is the dock's apps among them, in the
 * chosen order. Apps lists every offered app, so an app left out of the dock is never out of
 * reach. `byId` finds any configured widget, offered or not.
 */
export function useApps(): {
	available: ComputedRef<OfferedApp[]>;
	pinned: ComputedRef<OfferedApp[]>;
	byId: (id: string | null) => ConfiguredWidget | undefined;
} {
	const configured = useConfiguredWidgets();
	const ids = useCoreState<string[]>("widgets.available", []);
	const settings = useSettings();
	const available = computed(() => {
		const setUp = new Set(ids.value);
		return configured.value
			.filter(
				(w) =>
					!w.hidden && (setUp.has(w.id) || settings.value.showUnavailableApps),
			)
			.map((w) => ({ ...w, setUp: setUp.has(w.id) }));
	});
	const pinned = computed(() => {
		const offered = new Map(available.value.map((a) => [a.id, a]));
		return settings.value.pinnedApps
			.map((id) => offered.get(id))
			.filter((a): a is OfferedApp => !!a);
	});
	const byId = (id: string | null) =>
		id === null ? undefined : configured.value.find((w) => w.id === id);
	return { available, pinned, byId };
}
