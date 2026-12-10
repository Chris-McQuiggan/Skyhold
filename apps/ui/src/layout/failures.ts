/**
 * Forced widget failures, to check fail-soft behaviour (a forced T1 widget error
 * shows an unavailable tile without affecting other widgets). Set with `?fail=clock,recipes` in
 * the renderer URL, or from tests. Only the named widgets fail, and only inside their frames.
 */
import { reactive } from "vue";

export const forcedFailures = reactive(new Set<string>());

export function readForcedFailures(search: string): void {
	const value = new URLSearchParams(search).get("fail");
	for (const type of value?.split(",") ?? [])
		if (type) forcedFailures.add(type.trim());
}
