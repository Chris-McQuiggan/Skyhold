/**
 * Timers here and on a list, whatever happens in whatever order (ADR-049): people use them at both ends
 * while the connection breaks, the list is lost, the hub starts anew, answers do not arrive and an
 * administrator changes where they are kept. Once all is well again the two are the same, no timer is
 * there twice, and each has rung that nobody cancelled. A sequence that fails says its number, and is
 * the same every time.
 */
import type { ListedTimer } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimerSourceSetting } from "../src/services/timer-source";
import { MemoryDocumentStore } from "../src/store/document-store";
import { ENDLESS, kitchen, minutes, seconds } from "./timer-lists";

afterEach(() => vi.useRealTimers());

const SEQUENCES = Number(process.env.SEQUENCES ?? 60);
const FIRST = Number(process.env.FIRST ?? 1);
const STEPS = 40;
/** For a slow computer, several times what they take. */
const WITHIN_MS = 30_000 + SEQUENCES * 400;

/** Numbers that only look random (mulberry32). */
function numbers(seed: number) {
	let a = seed * 0x9e3779b1;
	const next = () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
	return {
		upTo: (n: number) => Math.floor(next() * n),
		one: <T>(of: readonly T[]): T | undefined =>
			of[Math.floor(next() * of.length)],
	};
}

const THERE: TimerSourceSetting = { use: "list", list: "home/kitchen" };

const isActive = (t: ListedTimer) =>
	t.state === "running" || t.state === "paused";

async function play(seed: number, keepsOwn: boolean) {
	const { upTo, one } = numbers(seed);
	const store = new MemoryDocumentStore();
	let hub = await kitchen({ keepsOwn }, { store });
	const { home, list } = hub;
	const log: string[] = [];
	const rang = new Set<string>();
	/** Those that somebody cancelled, or that were lost before the hub had heard of them. */
	const gone = new Set<string>();
	/** Those that the hub ever knew. One that began and ended while it was cut off, it did not. */
	const known = new Set<string>();
	const label = (e: { data: unknown }) => (e.data as { label: string }).label;
	const hear = () => {
		hub.core.events.on("timer.started", (e) => known.add(label(e)));
		hub.core.events.on("timer.finished", (e) => {
			known.add(label(e));
			rang.add(label(e));
		});
	};
	hear();
	let named = 0;
	let reached = true;
	const name = () => `L${++named}`;

	const keep = (timerSource: TimerSourceSetting) =>
		hub.core.settings.update({ timerSource });

	const here = () => one(hub.timers().filter((t) => t.state !== "finished"));
	const there = () => one(list.list.timers.filter(isActive));
	const steps: Record<string, () => Promise<unknown> | void> = {
		"start here": () => hub.start(1 + upTo(6), name()),
		"pause or resume here": () => {
			const t = here();
			return (
				t && hub.press(t.state === "running" ? "pause" : "resume", t.label)
			);
		},
		"more here": () => {
			const t = here();
			return t && hub.more(1 + upTo(3), t.label);
		},
		"cancel here": () => {
			const t = here();
			if (!t) return;
			gone.add(t.label!);
			return hub.press("cancel", t.label);
		},
		"stop here": () => {
			const t = one(hub.timers().filter((x) => x.state === "finished"));
			return t && hub.press("dismiss", t.label);
		},
		"start there": () => void list.start((1 + upTo(6)) * 60_000, name()),
		"pause or resume there": () => {
			const t = there();
			if (t) list[t.state === "running" ? "pause" : "resume"](t.id);
		},
		"more or less there": () => {
			const t = there();
			if (t) list.extend(t.id, (upTo(5) - 2) * 45_000);
		},
		"cancel there": () => {
			const t = there();
			if (!t) return;
			gone.add(t.name!);
			list.cancel(t.id);
		},
		"cut off": () => {
			reached = false;
			home.cutOff();
		},
		back: () => {
			reached = true;
			home.back();
		},
		forget: () => {
			reached = false;
			home.cutOff();
			for (const t of list.list.timers)
				if (isActive(t) && !known.has(t.name!)) gone.add(t.name!);
			home.forget();
		},
		"answers fail": () =>
			home.next(
				...Array.from({ length: 1 + upTo(3) }, () =>
					one(["unheard", "unanswered", "slow"] as const)!,
				),
			),
		"keep them here": () => void keep({ use: "hub" }),
		"keep them there": () => void keep(THERE),
		"hub starts anew": async () => {
			hub.core.stop();
			await seconds(upTo(40));
			hub = await kitchen({}, { store }, home);
			hear();
			for (const t of hub.timers())
				if (t.state === "finished") rang.add(t.label!);
		},
	};
	const often = [
		...Object.keys(steps),
		"back",
		"back",
		"start here",
		"start there",
	];
	for (let i = 0; i < STEPS; i++) {
		const step = one(often)!;
		log.push(`${step}${reached ? "" : " (away)"}`);
		try {
			await steps[step]!();
		} catch (error) {
			// What was pressed had changed in that very moment.
			if (!/"(unknown-timer|not-\w+|finished)"/.test(String(error)))
				throw error;
		}
		// Often not even an instant passes.
		if (upTo(3)) await seconds(upTo(45));
	}
	home.next();
	home.back();
	keep(THERE);
	await minutes(2);

	const said = `sequence ${seed}: ${log.join(", ")}`;
	expect(home.asked.length, said).toBeLessThan(ENDLESS);
	const sum = (all: string[]) => [...all].sort();
	const both = {
		here: sum(hub.shown().filter((t) => !t.includes("finished"))),
		there: sum(list.shown()),
	};
	/** Those that should have rung and did not, once every timer has run out. */
	const silent = async () => {
		for (const t of hub.timers().filter((x) => x.state === "paused"))
			await hub.press("resume", t.label);
		const runs = () =>
			hub.timers().some((t) => t.state === "running") || list.shown().length;
		for (let i = 0; i < 30 && runs(); i++) await minutes(2);
		return [...known].filter((t) => !rang.has(t) && !gone.has(t));
	};
	return { hub, list, said, both, silent };
}

/** "name state seconds", with a second or two between the two sides. */
const near = (a: string, b: string) => {
	const [nameA, stateA, leftA] = a.split(" ");
	const [nameB, stateB, leftB] = b.split(" ");
	return (
		nameA === nameB &&
		stateA === stateB &&
		Math.abs(Number(leftA) - Number(leftB)) <= 2
	);
};

describe("whatever happens in whatever order", () => {
	it(
		"ends with the same timers here and there, each once, and each that was kept has rung",
		async () => {
			for (let seed = FIRST; seed < FIRST + SEQUENCES; seed++) {
				const { hub, said, both, silent, list } = await play(seed, false);
				const same =
					both.here.length === both.there.length &&
					both.here.every((t, i) => near(t, both.there[i]!));
				expect(same ? "same" : both, said).toBe("same");
				expect(await silent(), said).toEqual([]);
				expect(list.shown(), said).toEqual([]);
				hub.core.stop();
				vi.useRealTimers();
			}
		},
		WITHIN_MS,
	);

	it(
		"puts none back that a satellite has itself, and rings for it all the same",
		async () => {
			for (let seed = FIRST; seed < FIRST + SEQUENCES / 3; seed++) {
				const { hub, said, both, silent } = await play(seed, true);
				// What is on the list is here too. More may be here, which the list has lost.
				const missing = both.there.filter(
					(t) => !both.here.some((h) => near(h, t)),
				);
				expect(missing, said).toEqual([]);
				expect(await silent(), said).toEqual([]);
				hub.core.stop();
				vi.useRealTimers();
			}
		},
		WITHIN_MS,
	);
});
