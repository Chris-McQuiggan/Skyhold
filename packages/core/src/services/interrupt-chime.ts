/**
 * The sound of an interrupt, such as the doorbell (design 4.4): a chime as it is raised. When the
 * display was off, it chimes once more as the display's own sound comes back, because a panel's
 * only speaker may be its display (ADR-044). An interrupt updated in place, such as the same ring
 * by a second route, does not chime again, and one that has ended goes quiet at once. A reminder that
 * nothing says aloud chimes the same (`ring`, ADR-051).
 *
 * State: `notifications.chime`, set while it sounds, else null. The renderer plays it at the
 * Notifications volume (ADR-036), again each time `seq` changes.
 */
import type { Clock } from "../clock";
import type { EventBus } from "../events";
import type { StateTree } from "../state";

export interface Chime {
	seq: number;
}

/** How long it stays in the state: longer than the renderer's chime. */
const SOUNDS_MS = 4_000;

export class InterruptChime {
	private seq = 0;
	private sounding: string | null = null;
	private timer: unknown = undefined;
	/** It came while the display's sound was gone, so its first chime may not have been heard. */
	private unheard: string | null = null;
	private readonly unsubscribe: Array<() => void>;

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
		events: EventBus,
		/** The display is off, or has only just come on. */
		private readonly displaySoundGone: () => boolean,
	) {
		this.state.set("notifications.chime", null);
		this.unsubscribe = [
			events.on("notification.raised", (e) => {
				const { id, urgency } = e.data as { id: string; urgency: string };
				if (urgency === "interrupt") this.ring(id);
			}),
			events.on("notification.ended", (e) =>
				this.end((e.data as { id: string }).id),
			),
			events.on("notification.downgraded", (e) =>
				this.end((e.data as { id: string }).id),
			),
		];
	}

	/** Chime for a notification that shows, once. */
	ring(id: string): void {
		if (this.displaySoundGone()) this.unheard = id;
		this.sound(id);
	}

	/** It chimes now. */
	sounds(): boolean {
		return this.sounding !== null;
	}

	/** Quiet at once, and not heard again as the display's sound comes back (`notify.silence`). */
	silence(): void {
		this.unheard = null;
		if (this.sounding) this.quiet();
	}

	/** The display is on again, with its sound as far as anyone can tell. */
	outputBack(): void {
		if (this.unheard) this.sound(this.unheard);
		this.unheard = null;
	}

	dispose(): void {
		for (const off of this.unsubscribe) off();
		this.clock.clearTimeout(this.timer);
	}

	private sound(id: string): void {
		this.sounding = id;
		this.state.set("notifications.chime", { seq: ++this.seq });
		this.clock.clearTimeout(this.timer);
		this.timer = this.clock.setTimeout(() => this.quiet(), SOUNDS_MS);
	}

	private quiet(): void {
		this.clock.clearTimeout(this.timer);
		this.sounding = null;
		this.state.set("notifications.chime", null);
	}

	private end(id: string): void {
		if (this.unheard === id) this.unheard = null;
		if (this.sounding === id) this.quiet();
	}
}
