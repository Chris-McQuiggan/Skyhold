/**
 * A carousel with no ends, for a glance that shows one of several things at a time. Swiping or
 * `turn` moves it. It also turns by itself when asked to, and waits a while after a touch so it
 * never turns under someone using it.
 *
 * Pages are numbered without wrapping (`position`), and each shows the item at its number modulo
 * the count, so the turn from the last item to the first moves the same way as any other.
 */
import {
	computed,
	nextTick,
	onScopeDispose,
	ref,
	watch,
	type ComputedRef,
	type Ref,
} from "vue";
import { useSwipe } from "./useSwipe";

/** No turning by itself for this long after a touch. */
const REST_MS = 60_000;

export function useCarousel<T>(options: {
	items: ComputedRef<T[]>;
	id: (item: T) => string;
	viewport: Ref<HTMLElement | null>;
	/** Whether it turns by itself, and how long each item shows. */
	rotates: () => boolean;
	rotateMs: () => number;
	/** Any touch, also one on the buttons. */
	touched?: () => void;
}) {
	const { items, id, viewport } = options;
	const idOf = (item: T | undefined) =>
		item === undefined ? undefined : id(item);

	const position = ref(0);
	const count = computed(() => items.value.length);
	const wrap = (n: number) => ((n % count.value) + count.value) % count.value;
	const index = computed(() => (count.value ? wrap(position.value) : 0));
	const pages = computed(() =>
		(count.value > 1 ? [-1, 0, 1] : count.value ? [0] : []).map((by) => {
			const at = position.value + by;
			return { at, by, item: items.value[wrap(at)]! };
		}),
	);

	// ---- Keeping its place -----------------------------------------------------------------------
	const animate = ref(true);
	let currentId = idOf(items.value[0]);
	watch(index, () => (currentId = idOf(items.value[index.value])));
	// Items coming, going or changing order leave the one being read in place.
	watch(
		() => items.value.map(id),
		async (ids, before) => {
			if (ids.join("\n") === before.join("\n")) return;
			const at = ids.indexOf(currentId ?? "");
			animate.value = false;
			position.value = at >= 0 ? at : Math.min(index.value, ids.length - 1);
			if (position.value < 0) position.value = 0;
			currentId = ids[position.value];
			await nextTick();
			// Painted without the transition before it is allowed again.
			void viewport.value?.offsetWidth;
			animate.value = true;
		},
		// Before the index watcher could take the new order's item for the one being read.
		{ flush: "sync" },
	);

	// ---- Turning by itself -----------------------------------------------------------------------
	const rotates = computed(() => options.rotates() && count.value > 1);
	const rotateMs = computed(options.rotateMs);
	let turnTimer: ReturnType<typeof setTimeout> | undefined;
	function schedule(after = rotateMs.value) {
		clearTimeout(turnTimer);
		if (!rotates.value) return;
		turnTimer = setTimeout(() => {
			position.value++;
			schedule();
		}, after);
	}
	watch([rotates, rotateMs], () => schedule(), { immediate: true });
	onScopeDispose(() => clearTimeout(turnTimer));

	function touched() {
		schedule(Math.max(REST_MS, rotateMs.value));
		options.touched?.();
	}
	function turn(by: 1 | -1) {
		position.value += by;
		touched();
	}
	const swipe = useSwipe(viewport, {
		enabled: () => count.value > 1,
		turn,
		touched,
	});

	/** Turn to an item, the shorter way round; not a touch. False when it is not there. */
	function go(itemId: string): boolean {
		const at = items.value.findIndex((i) => id(i) === itemId);
		if (at < 0) return false;
		const n = count.value;
		const by = (((at - index.value) % n) + n) % n;
		position.value += by > n / 2 ? by - n : by;
		return true;
	}

	return { count, index, pages, animate, turn, go, ...swipe };
}
