/**
 * The hub's own audio that Now playing shows, in the element and in the dock (ADR-021 D4): an
 * audio cast, and the hub player (ADR-030). One place, so the two always offer the same.
 */
import type { HubPlayerState, WebNowPlaying } from "@skyhold/core";
import { computed } from "vue";
import { useCoreState } from "../../bridge/useCore";
import { useNow } from "../../time";
import { useCastSession } from "../cast/useCastPlayback";

export function useHubSession() {
	const now = useNow();
	/** Paused and cleared from Now playing: by hand, or after two hours (`media.clear`). */
	const cleared = useCoreState<string[]>("media.cleared", []);
	/** An audio cast is the hub's own session (DLNA plugin D2). */
	const cast = useCastSession();
	const castShown = computed(() =>
		cast.value &&
		cast.value.mediaClass === "audio" &&
		cast.value.desired !== "stopped" &&
		!cleared.value.includes("cast")
			? cast.value
			: null,
	);
	/** The hub player, when it is the hub's session and no cast is. */
	const hub = useCoreState<HubPlayerState | null>("media.hubPlayer", null);
	const hubShown = computed(() => {
		const h = hub.value;
		if (
			!h ||
			!h.queue.length ||
			h.state === "idle" ||
			cleared.value.includes("hub")
		)
			return null;
		const item = h.queue[h.index];
		return item ? { h, item } : null;
	});
	const hubPosition = computed(() => {
		const h = hub.value;
		if (!h) return 0;
		const elapsed =
			h.desired === "playing"
				? (now.value.epochMilliseconds - h.measuredAt) / 1000
				: 0;
		return Math.max(0, h.positionSec + elapsed);
	});
	const web = useCoreState<WebNowPlaying | null>("media.web", null);
	const webMedia = computed(() =>
		cleared.value.includes("web") ? null : web.value,
	);
	return { webMedia, castShown, hubShown, hubPosition };
}
