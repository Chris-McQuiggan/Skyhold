import { computed, type ComputedRef } from "vue";
import { useCoreState } from "../bridge/useCore";

export interface HealthItem {
	id: string;
	kind: string;
	status: string;
	reason?: string;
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
