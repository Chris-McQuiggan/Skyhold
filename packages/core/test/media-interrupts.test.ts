import { afterEach, describe, expect, it, vi } from "vitest";
import { onMediaInterrupts } from "../src/services/media-interrupts";
import type { NotificationInput } from "../src/services/notifications";
import { makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

function setup() {
	const core = makeCore();
	const seen: string[] = [];
	onMediaInterrupts(core.events, {
		pause: () => seen.push("pause"),
		resume: () => seen.push("resume"),
	});
	const ring = (extra: Partial<NotificationInput> = {}) =>
		core.notifications.raise(
			{ key: "door", urgency: "interrupt", title: "Door", ...extra },
			{ ...ui },
		);
	return { core, seen, ring };
}
const policy = (extra = {}) => ({
	interruptPolicy: {
		pauseMedia: true,
		resumeOnDismiss: true,
		downgradeAfterMs: 1_000,
		...extra,
	},
});

describe("media and interrupts (design 4.4)", () => {
	it("pauses, and resumes when the last interrupt is dismissed", () => {
		const { core, seen, ring } = setup();
		ring();
		ring({ key: "other" });
		core.notifications.dismissKey("door");
		expect(seen).toEqual(["pause", "pause"]);
		core.notifications.dismissKey("other");
		expect(seen.at(-1)).toBe("resume");
	});

	it("follows the interrupt's own policy", () => {
		const { core, seen, ring } = setup();
		ring(policy({ pauseMedia: false }));
		core.notifications.dismissKey("door");
		expect(seen).toEqual([]);
		ring(policy({ resumeOnDismiss: false }));
		core.notifications.dismissKey("door");
		expect(seen).toEqual(["pause"]);
	});

	it("keeps media paused after an unanswered one, whenever its notice goes", async () => {
		const { core, seen, ring } = setup();
		ring(policy());
		await vi.advanceTimersByTimeAsync(1_000);
		expect(core.notifications.presented().notices).toHaveLength(1);
		core.notifications.dismissKey("door");
		expect(seen).toEqual(["pause"]);
	});

	it("treats a ring after an unanswered one as new, with one entry for both (ADR-044)", async () => {
		const { core, seen, ring } = setup();
		const first = ring(policy());
		expect(ring(policy()).updated).toBe(true);
		await vi.advanceTimersByTimeAsync(1_000);
		const second = ring(policy());
		expect(second.updated).toBe(false);
		expect(second.id).not.toBe(first.id);
		expect(seen).toEqual(["pause", "pause"]);
		const p = core.notifications.presented();
		expect(p.interrupt?.id).toBe(second.id);
		expect(p.notices).toEqual([]);
		expect(core.state.get("notifications.history")).toMatchObject({
			items: [],
			unseen: 0,
		});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(core.notifications.presented().notices[0]?.id).toBe(second.id);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(core.state.get("notifications.history")).toMatchObject({
			items: [{ id: second.id, ended: "expired", unattended: true }],
			unseen: 1,
		});
	});
});
