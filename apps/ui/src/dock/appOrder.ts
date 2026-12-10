import { inOrder, moved } from "@skyhold/ui-kit";
import { computed, ref, watch, type ComputedRef } from "vue";
import { useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { useApps, useConfiguredWidgets, type OfferedApp } from "./apps";

/**
 * The offered apps in the order of the Apps menu (`appOrder`), and changing it. A change shows
 * at once; if the core refuses it (or the PIN prompt is cancelled), the saved order is back.
 */
export function useAppOrder(): {
	apps: ComputedRef<OfferedApp[]>;
	custom: ComputedRef<boolean>;
	move: (id: string, target: string) => Promise<void>;
	reset: () => Promise<void>;
} {
	const invoke = useInvoke();
	const settings = useSettings();
	const configured = useConfiguredWidgets();
	const { available } = useApps();
	const pending = ref<string[] | null>(null);
	const order = computed(() => pending.value ?? settings.value.appOrder);
	watch(
		() => settings.value.appOrder,
		() => (pending.value = null),
	);
	const apps = computed(() => {
		const byId = new Map(available.value.map((a) => [a.id, a]));
		return inOrder([...byId.keys()], order.value).map((id) => byId.get(id)!);
	});

	async function save(appOrder: string[]) {
		pending.value = appOrder;
		const mine = pending.value;
		const result = await invoke("settings.update", { appOrder });
		if (result.status !== "ok" && pending.value === mine) pending.value = null;
	}
	return {
		apps,
		custom: computed(() => order.value.length > 0),
		move: (id, target) =>
			save(
				moved(
					inOrder(
						configured.value.map((w) => w.id),
						order.value,
					),
					apps.value.map((a) => a.id),
					id,
					target,
				),
			),
		reset: () => save([]),
	};
}
