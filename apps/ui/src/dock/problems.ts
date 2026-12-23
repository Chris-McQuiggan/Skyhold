import { computed, type ComputedRef } from "vue";
import { useI18n } from "vue-i18n";
import { healthLines, healthText, type HealthMessage } from "@skyhold/core";
import { useCoreState } from "../bridge/useCore";

export interface HealthItem {
	id: string;
	kind: string;
	status: string;
	reason?: string;
	messages?: HealthMessage[];
	visibility?: "display" | "admin";
}

/** Everything not working, with its reason, so a failing plugin is never silent (design 9). */
export function useProblems(): ComputedRef<HealthItem[]> {
	const health = useCoreState<Record<string, HealthItem>>("health.items", {});
	return computed(() =>
		Object.values(health.value).filter(
			(h) => h.status !== "ok" && h.visibility !== "admin",
		),
	);
}

/**
 * What an item says, a line per message in the panel's language (ADR-043), or its status when it
 * gives no reason.
 */
export function useProblemLines(): (item: HealthItem) => string[] {
	const { t, te, locale } = useI18n();
	return (item) => {
		const lines = healthLines(
			item,
			(key, named) => (te(key) ? t(key, named) : undefined),
			locale.value,
		);
		return lines.length ? lines : [t(`settings.health.${item.status}`)];
	};
}

/** One message in the panel's language (ADR-043), or the English the hub sent when it has none. */
export function useSays(): (
	says: HealthMessage | undefined,
	english: string | undefined,
) => string | undefined {
	const { t, te, locale } = useI18n();
	return (says, english) =>
		says
			? healthText(
					says,
					(key, named) => (te(key) ? t(key, named) : undefined),
					locale.value,
				)
			: english;
}
