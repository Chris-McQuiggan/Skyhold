/**
 * How an interrupt, such as the doorbell, pauses the hub's media (design 4.4), shared by every hub
 * source. Media pauses unless the interrupt says not to, and resumes when the last one is dismissed,
 * unless it says not to. An unanswered interrupt that became a notice no longer counts: media stays
 * paused until someone resumes it, because they may have gone to the door.
 */
import type { EventBus } from "../events";

export function onMediaInterrupts(
	events: EventBus,
	handlers: { pause(): void; resume(): void },
): void {
	const open = new Set<string>();
	events.on("notification.raised", (e) => {
		const d = e.data as { id: string; urgency: string; pauseMedia?: boolean };
		if (d.urgency !== "interrupt" || d.pauseMedia === false) return;
		open.add(d.id);
		handlers.pause();
	});
	events.on("notification.downgraded", (e) => {
		open.delete((e.data as { id: string }).id);
	});
	events.on("notification.ended", (e) => {
		const d = e.data as { id: string; resumeMedia?: boolean };
		if (!open.delete(d.id) || open.size || d.resumeMedia === false) return;
		handlers.resume();
	});
}
