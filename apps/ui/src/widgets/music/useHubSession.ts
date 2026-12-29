/**
 * The hub's own media that Now playing shows, in the element and in the dock (ADR-021 D4): a web
 * widget's (ADR-033), native video (ADR-022), an audio cast, and the hub player (ADR-030). One
 * place, so the two always offer the same.
 *
 * Of several, the one that plays shows, else the one paused last (`media.session`): also what a
 * request that names none is for.
 */
import type {
	HubPlayerState,
	MediaSession,
	WebNowPlaying,
} from "@skyhold/core";
import { computed } from "vue";
import { useCoreState } from "../../bridge/useCore";
import { useNow } from "../../time";
import { useCastSession } from "../cast/useCastPlayback";
import { useVideoSession } from "../watch/useVideoPlayback";

/** The hub's sources, in the order they show when the hub's session is none of them. */
const SOURCES = ["video", "cast", "hub", "web"] as const;
export type HubSource = (typeof SOURCES)[number];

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
	/** Native video from the Watch widget or among the photos. */
	const video = useVideoSession();
	const videoShown = computed(() =>
		video.value &&
		video.value.desired !== "stopped" &&
		!["stopped", "ended", "error"].includes(video.value.state)
			? video.value
			: null,
	);
	/** The hub player, with something in its queue. */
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
	const session = useCoreState<MediaSession | null>("media.session", null);
	/** Which one to show; null with nothing that plays or is paused on the hub. */
	const shown = computed<HubSource | null>(() => {
		const there = {
			video: videoShown.value,
			cast: castShown.value,
			hub: hubShown.value,
			web: webMedia.value,
		};
		const source = session.value?.active ? session.value.source : undefined;
		if (source && there[source]) return source;
		if (there.web?.state === "playing") return "web";
		return SOURCES.find((x) => there[x]) ?? null;
	});
	return { webMedia, videoShown, castShown, hubShown, hubPosition, shown };
}
