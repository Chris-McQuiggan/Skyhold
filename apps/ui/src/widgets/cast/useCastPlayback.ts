/**
 * Plays the hub's cast session (`media.cast`) in a media element and reports back with the
 * UI-only `cast.report`, so the core can tell the sender (DLNA GENA events). The element follows
 * what the core asks for: the item (by generation), play or pause, seeks and mute. Its loudness is
 * the Media volume and the cast target's level adjustment (ADR-036), through the media sound path.
 */
import type { CastSession } from "@skyhold/core";
import { onBeforeUnmount, watch, type Ref } from "vue";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useMediaSound } from "../../mediaSound";

export function useCastSession() {
	return useCoreState<CastSession | null>("media.cast", null);
}

export function useCastPlayback(
	element: Ref<HTMLMediaElement | null>,
	accepts: (s: CastSession) => boolean,
): void {
	const cast = useCastSession();
	const invoke = useInvoke();
	useMediaSound(element, () => cast.value?.instanceId);
	let generation = -1;
	let seekSeq = 0;
	let lastReport = 0;

	const report = (
		state: "playing" | "paused" | "stopped" | "transitioning",
		error?: string,
	) => {
		const el = element.value;
		const s = cast.value;
		if (!el || !s || s.generation !== generation) return;
		lastReport = Date.now();
		void invoke("cast.report", {
			generation,
			state,
			positionSec: Number.isFinite(el.currentTime) ? el.currentTime : 0,
			...(Number.isFinite(el.duration) && el.duration > 0
				? { durationSec: el.duration }
				: {}),
			...(error ? { error } : {}),
		});
	};

	const apply = () => {
		const el = element.value;
		const s = cast.value;
		if (!el) return;
		if (!s || !accepts(s) || s.desired === "stopped") {
			if (!el.paused) el.pause();
			if (s && s.generation === generation && s.desired === "stopped")
				el.removeAttribute("src");
			return;
		}
		if (s.generation !== generation) {
			generation = s.generation;
			seekSeq = s.seek?.seq ?? 0;
			el.src = s.url;
			el.load();
		}
		el.muted = s.muted;
		if (s.seek && s.seek.seq !== seekSeq) {
			seekSeq = s.seek.seq;
			el.currentTime = s.seek.seconds;
		}
		if (s.desired === "playing" && el.paused) {
			const started = generation;
			void el.play().catch((error: unknown) => {
				// A pause or a new item interrupted it: nothing failed.
				if (
					started !== generation ||
					(error instanceof DOMException && error.name === "AbortError")
				)
					return;
				// A media error also fires `error`, which reports it with its reason.
				if (el.error) return;
				report("stopped", failure(error));
			});
		}
		if (s.desired === "paused" && !el.paused) el.pause();
	};

	watch([cast, element], apply, { immediate: true, deep: true });

	const listen = (el: HTMLMediaElement) => {
		el.addEventListener("playing", () => report("playing"));
		el.addEventListener("pause", () => {
			if (!el.ended) report("paused");
		});
		el.addEventListener("waiting", () => report("transitioning"));
		el.addEventListener("ended", () => report("stopped"));
		el.addEventListener("error", () => {
			// Removing the source after a stop is not a failure.
			if (!el.getAttribute("src")) return;
			report("stopped", failure(el.error));
		});
		el.addEventListener("timeupdate", () => {
			if (Date.now() - lastReport >= 1000)
				report(el.paused ? "paused" : "playing");
		});
	};
	const stopWatch = watch(element, (el) => el && listen(el), {
		immediate: true,
	});
	onBeforeUnmount(() => {
		stopWatch();
		element.value?.pause();
	});
}

const MEDIA_ERRORS: Record<number, string> = {
	1: "aborted",
	2: "network",
	3: "decode",
	4: "unsupported",
};

/** What went wrong, for the log: the media error's kind and the browser's own words. */
export function failure(error: unknown): string {
	const parts = ["The hub could not play this"];
	if (error && typeof error === "object") {
		const { code, name, message } = error as {
			code?: unknown;
			name?: unknown;
			message?: unknown;
		};
		const kind =
			typeof code === "number" && MEDIA_ERRORS[code]
				? MEDIA_ERRORS[code]
				: typeof name === "string"
					? name
					: "";
		const words = typeof message === "string" ? message : "";
		const detail = [kind, words].filter(Boolean).join(": ");
		if (detail) parts.push(`(${detail})`);
	}
	return parts.join(" ").slice(0, 200);
}
