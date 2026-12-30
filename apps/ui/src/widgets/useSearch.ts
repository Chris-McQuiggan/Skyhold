/**
 * The search page of an app that shows a library. What was last searched for is in the app's snapshot:
 * so the app can be opened on a search, such as by voice (ADR-047), and shows what is found again when
 * it comes back.
 */
import type { LibrarySnapshot } from "@skyhold/core";
import { computed, reactive, ref, shallowRef, watch } from "vue";

export type SearchState = "idle" | "searching" | "done" | "failed";

export function useSearch<T>(
	snapshot: () => LibrarySnapshot,
	save: (patch: LibrarySnapshot) => void,
	/** What is found; nothing when that cannot be told. */
	find: (words: string) => Promise<readonly T[] | null>,
) {
	/** What was last searched for, and the words in the field meanwhile. */
	const words = computed(() => snapshot().search ?? "");
	const text = ref("");
	watch(words, (now) => (text.value = now), { immediate: true });

	const found = shallowRef<readonly T[]>([]);
	const state = ref<SearchState>("idle");
	/** Tells one search from another, once the page shows it. */
	const wanted = computed(() => {
		const { tab, search, searches = 0 } = snapshot();
		return tab === "search" && search ? `${searches} ${search}` : undefined;
	});
	let latest: string | undefined;
	watch(
		wanted,
		async (now) => {
			if (now === undefined || now === latest) return;
			latest = now;
			found.value = [];
			state.value = "searching";
			const items = await find(words.value);
			// Something else is searched for by now.
			if (now !== latest) return;
			found.value = items ?? [];
			state.value = items ? "done" : "failed";
		},
		{ immediate: true },
	);

	/** Search for the words in the field. */
	function run() {
		const search = text.value.trim();
		if (search) save({ search, searches: (snapshot().searches ?? 0) + 1 });
	}

	return reactive({ text, words, found, state, run });
}
