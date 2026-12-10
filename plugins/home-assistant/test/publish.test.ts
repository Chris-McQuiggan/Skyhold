import { describe, expect, it } from "vitest";
import { changedPublisher, REPEAT_MS } from "../src/publish";

describe("what the entity handler sends the core", () => {
	it("sends derived data when it changes, or once it is a minute old, not on every entity change", () => {
		let at = 0;
		const out: Array<[string, unknown]> = [];
		const send = changedPublisher(
			(c, d) => out.push([c, d]),
			() => at,
		);
		send("presence", { present: true, updatedAt: "a" });
		// A thousand entity changes elsewhere, each giving the same presence with a new time.
		for (let i = 0; i < 1000; i++) {
			at += 10;
			send("presence", { present: true, updatedAt: `t${i}` });
		}
		expect(out).toHaveLength(1);
		// A real change goes at once.
		send("presence", { present: false, updatedAt: "b" });
		expect(out).toHaveLength(2);
		// Each capability is followed on its own.
		send("weather.current", { temperature: 7 });
		expect(out).toHaveLength(3);
		// Unchanged, but old enough to refresh its age.
		at += REPEAT_MS;
		send("presence", { present: false, updatedAt: "c" });
		expect(out.at(-1)).toEqual([
			"presence",
			{ present: false, updatedAt: "c" },
		]);
	});
});
