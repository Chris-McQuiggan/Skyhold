/**
 * A camera's still image, fetched through the media path (ADR-019) and refreshed. A new image
 * replaces the previous one only once it has decoded, so the picture never goes blank after the
 * first. Nothing is fetched while the display is off.
 */
import type { CameraInfo, MediaRef } from "@skyhold/sdk";
import type { DisplayState } from "@skyhold/core";
import { computed, onScopeDispose, ref, watch } from "vue";
import { useCoreState } from "../../bridge/useCore";

/** A picture older than this while it should be refreshing is shown as not updating. */
const OLD_MS = 15_000;
const TIMEOUT_MS = 12_000;

export function useStill(options: {
	camera: () => CameraInfo;
	/** A large view: use the best still once there is a picture. */
	high: () => boolean;
	/** Time between one picture and the request for the next; null for a single picture. */
	everyMs: () => number | null;
}) {
	const display = useCoreState<DisplayState | null>("display", null);
	const asleep = computed(() => display.value?.power === "off");
	const src = ref<string | null>(null);
	/** When the picture shown arrived. */
	const at = ref<number | null>(null);
	const failed = ref(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let abort: AbortController | undefined;
	let stopped = false;
	/** When refreshing (re)started: a picture from before it is allowed time to be replaced. */
	let since = Date.now();

	async function fetchOne(
		url: MediaRef,
		signal: AbortSignal,
	): Promise<boolean> {
		let blob: string | undefined;
		try {
			const res = await fetch(url, {
				cache: "no-store",
				signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
			});
			if (!res.ok) return false;
			blob = URL.createObjectURL(await res.blob());
			const img = new Image();
			img.src = blob;
			if (typeof img.decode === "function") await img.decode();
			if (signal.aborted) throw new Error("no longer wanted");
			const old = src.value;
			src.value = blob;
			at.value = Date.now();
			if (old) URL.revokeObjectURL(old);
			return true;
		} catch {
			// The last picture stays; `isOld` says so once it is no longer current.
			if (blob) URL.revokeObjectURL(blob);
			return false;
		}
	}

	async function load(): Promise<void> {
		abort?.abort();
		const { signal } = (abort = new AbortController());
		const camera = options.camera();
		const small = camera.stillSmall ?? camera.still;
		// A small view keeps to the small still, so nothing decodes 4K for a thumbnail. A large
		// one starts with it, being the fastest, and then uses the best.
		const best = options.high() ? (camera.stillHigh ?? camera.still) : small;
		const first = best !== small && src.value === null;
		let ok = await fetchOne(first ? small : best, signal);
		if (!ok && !signal.aborted && best !== camera.still)
			ok = await fetchOne(camera.still, signal);
		if (signal.aborted) return;
		failed.value = !ok;
		const wait = first && ok ? 0 : options.everyMs();
		if (wait !== null) timer = setTimeout(load, wait);
	}
	function restart(): void {
		clearTimeout(timer);
		abort?.abort();
		if (stopped || asleep.value) return;
		since = Date.now();
		// A page beside the current one keeps the picture it has.
		if (options.everyMs() === null && src.value) return;
		void load();
	}
	watch(
		[
			asleep,
			options.everyMs,
			options.high,
			() => options.camera().still,
			() => options.camera().stillHigh,
		],
		restart,
		{ immediate: true },
	);
	onScopeDispose(() => {
		stopped = true;
		clearTimeout(timer);
		abort?.abort();
		if (src.value) URL.revokeObjectURL(src.value);
	});

	const isOld = (nowMs: number) =>
		at.value !== null &&
		nowMs - at.value > OLD_MS &&
		(failed.value || nowMs - since > OLD_MS);
	return { src, at, failed, isOld };
}
