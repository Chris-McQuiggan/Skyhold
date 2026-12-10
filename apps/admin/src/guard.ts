/**
 * Unsaved changes: a page with edits it has not saved registers them here, and the console asks
 * before leaving it (another page in the navigation, back or forward), and the browser asks before
 * the tab is closed or reloaded.
 */
import { computed, onBeforeUnmount, ref, watch, type Ref } from "vue";

const pending = ref(new Set<symbol>());

/** True while any mounted page has unsaved changes. */
export const hasUnsavedChanges = computed(() => pending.value.size > 0);

/** Register a page's unsaved-changes flag for as long as the page is mounted. */
export function useUnsavedGuard(dirty: Ref<boolean>): void {
	const id = Symbol("unsaved");
	const sync = (on: boolean) => {
		const next = new Set(pending.value);
		if (on) next.add(id);
		else next.delete(id);
		pending.value = next;
	};
	watch(dirty, sync, { immediate: true });
	onBeforeUnmount(() => sync(false));
}

/** Forget every page's unsaved changes, once the person has chosen to leave without saving. */
export function discardUnsavedChanges(): void {
	pending.value = new Set();
}

if (typeof window !== "undefined")
	window.addEventListener("beforeunload", (event) => {
		if (!hasUnsavedChanges.value) return;
		event.preventDefault();
		// Older browsers show the prompt only when returnValue is set.
		event.returnValue = "";
	});
