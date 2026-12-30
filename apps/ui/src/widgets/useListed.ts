/**
 * What an app lists to choose from, told to the core in the order shown, so that someone can open
 * "the second one" by voice (ADR-047). There is nothing to choose from any more once it is gone.
 */
import { MAX_RESULTS } from "@skyhold/core";
import type { VoiceNamed } from "@skyhold/sdk";
import { onBeforeUnmount, watch } from "vue";
import { useInvoke } from "../bridge/useCore";
import { useWidget } from "./context";

export function useListed(items: () => readonly VoiceNamed[]): void {
	const { instance } = useWidget();
	const invoke = useInvoke();
	const listed = () =>
		items()
			.slice(0, MAX_RESULTS)
			.map(({ id, name }) => ({ id, name }));
	let told = false;
	const tell = (results: VoiceNamed[]) => {
		if (!told && !results.length) return;
		told = results.length > 0;
		void invoke("widget.results", { widgetId: instance.value.id, results });
	};
	watch(listed, tell, { immediate: true });
	onBeforeUnmount(() => tell([]));
}
