/**
 * An element's choice of what it shows (ADR-025): everything there is, or the chosen items. A
 * choice is kept exactly, also while an item is not available, until it is removed from the choice.
 */
import type { ElementOptions } from "@skyhold/core";
import { computed, type Ref } from "vue";

export function useElementChoice(
	options: () => ElementOptions,
	save: (patch: ElementOptions) => void,
	/** The option saying whether all items show, and the one listing the chosen items. */
	keys: { all: string; chosen: string },
	/** The ids of the items there are now, in the order they show. */
	available: Readonly<Ref<readonly string[]>>,
) {
	const chosen = computed(
		() => (options()[keys.chosen] ?? []) as readonly string[],
	);
	/** Chosen items that are not available now. */
	const gone = computed(() =>
		chosen.value.filter((id) => !available.value.includes(id)),
	);
	const all = computed({
		get: () => options()[keys.all] !== false,
		set: (on: boolean) =>
			save({
				[keys.all]: on,
				// Choosing starts from what is shown now, unless there is an earlier choice.
				...(!on && !chosen.value.length
					? { [keys.chosen]: available.value.slice(0, 100) }
					: {}),
			}),
	});
	const toggle = (id: string) =>
		save({
			[keys.chosen]: chosen.value.includes(id)
				? chosen.value.filter((x) => x !== id)
				: [...chosen.value, id],
		});
	const forget = () =>
		save({
			[keys.chosen]: chosen.value.filter((id) => !gone.value.includes(id)),
		});
	return { chosen, gone, all, toggle, forget };
}
