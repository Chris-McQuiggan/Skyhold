/** Players from `media.players` and a locally advancing position (design 4.6, ADR-021). */
import type { MediaPlayer, MediaPlayersState } from "@skyhold/sdk";
import { computed, type ComputedRef, type Ref } from "vue";
import { instanceEntry, useInstanceEntries } from "../../capabilities";

/**
 * The speakers of one provider instance: that of the library being shown, since items and
 * players of two providers cannot be mixed. So an app mapped to a second provider shows its
 * speakers, not the default provider's (ADR-029).
 */
export function usePlayers(instance: Readonly<Ref<string | undefined>>): {
	players: ComputedRef<MediaPlayer[]>;
	stale: ComputedRef<boolean>;
} {
	const byInstance = useInstanceEntries();
	const entry = computed(() =>
		instance.value
			? instanceEntry<MediaPlayersState>(
					byInstance.value,
					instance.value,
					"media.players",
				)
			: undefined,
	);
	return {
		players: computed(() => entry.value?.data.players ?? []),
		stale: computed(() => entry.value?.stale === true),
	};
}

/** Where playback is now: the reported position advanced by the time since it was measured. */
export function livePosition(
	p: {
		state: string;
		positionSec?: number;
		positionAt?: number;
		item?: { durationSec?: number };
	},
	now: Ref<Temporal.Instant>,
): number | null {
	if (p.positionSec === undefined) return null;
	const since =
		p.state === "playing" && p.positionAt !== undefined
			? Math.max(0, (now.value.epochMilliseconds - p.positionAt) / 1000)
			: 0;
	const at = p.positionSec + since;
	const max = p.item?.durationSec;
	return max ? Math.min(at, max) : at;
}

export function clock(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const r = String(s % 60).padStart(2, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}
