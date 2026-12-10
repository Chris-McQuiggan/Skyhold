import { DEFAULT_SETTINGS, type Settings } from "@skyhold/core";
import type { Ref } from "vue";
import { useCoreState } from "./bridge/useCore";

export function useSettings(): Readonly<Ref<Settings>> {
	return useCoreState<Settings>("settings.core", DEFAULT_SETTINGS);
}
