/**
 * The buttons for an audio cast, in Now playing and in the dock. They are for the cast itself
 * (`cast.media`), whatever else plays or is paused. With the queue of a speaker service behind it
 * (`media.castSource`) it is skipped there, for every speaker that plays it (ADR-021); otherwise
 * only on to what its sender queued.
 */
import type { CastSession, CastSource } from "@skyhold/core";
import { useCoreState, useInvoke } from "../../bridge/useCore";

export function useCastControls(cast: () => CastSession | null | undefined) {
	const source = useCoreState<CastSource | null>("media.castSource", null);
	const invoke = useInvoke();
	const can = (side: "next" | "previous") =>
		source.value
			? source.value[side]
			: side === "next" && cast()?.hasNext === true;
	const control = (action: "play" | "pause" | "stop" | "next" | "previous") => {
		const skips = action === "next" || action === "previous";
		return skips && source.value
			? invoke(`media.${action}`, { player: source.value.player })
			: invoke("cast.media", { action });
	};
	return { can, control };
}
