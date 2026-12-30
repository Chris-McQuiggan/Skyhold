/**
 * A stand-in for a provider of timer lists and what is behind it: Home Assistant, with voice satellites that
 * have a list each, and people who use those. It can be cut off, started anew without its timers, and
 * lose what it answers. It counts by its own clock.
 */
import {
	PluginError,
	type ListedTimer,
	type PluginContext,
	type PluginDefinition,
	type TimerList,
	type TimersState,
} from "@skyhold/sdk";
import { vi } from "vitest";
import type { Core, CoreOptions } from "../src/core";
import { inProcessLauncher } from "../src/plugins/in-process";
import type { Timer } from "../src/services/timers";
import { addPlugin, assistant, makeCore, ui } from "./helpers";

/** How many a list keeps of those that are over: the last ones. */
const ARCHIVED = 10;
/** How long it takes over a request that is slow. */
const SLOW_MS = 2_000;
/** Nobody asks this often. It answers no longer then, so that a test ends and says so. */
export const ENDLESS = 2_000;
/** Never the same again. */
let begun = 0;

type Settings = Partial<
	Pick<TimerList, "name" | "satellite" | "keepsOwn" | "ringing">
>;

export function timerLists(ids: Record<string, Settings>) {
	let ctx: PluginContext | undefined;
	let reached = true;
	let made = 0;
	const ends = new Map<string, ReturnType<typeof setTimeout>>();
	const asked: string[] = [];
	const lists: Record<string, TimerList> = {};
	/** As the hub was told last, which is what it knows while the lists cannot be reached. */
	let told: TimerList[] = [];
	for (const [id, settings] of Object.entries(ids))
		lists[id] = {
			id,
			name: id,
			live: true,
			since: "1",
			timers: [],
			...settings,
		};

	const publish = () => {
		if (reached)
			told = Object.values(lists).map((l) =>
				structuredClone({ ...l, since: String(begun) }),
			);
		ctx?.publish("timers", {
			version: 1,
			lists: told.map((l) => ({ ...l, live: reached })),
		} satisfies TimersState);
	};
	const change = (list: TimerList, id: string, to: Partial<ListedTimer>) => {
		clearTimeout(ends.get(id));
		list.timers = list.timers.map((t) => (t.id === id ? { ...t, ...to } : t));
		const now = list.timers.find((t) => t.id === id)!;
		if (now.state === "running")
			ends.set(
				id,
				setTimeout(() => over(list, id, "finished"), now.endsAt! - Date.now()),
			);
		publish();
	};
	const over = (
		list: TimerList,
		id: string,
		state: "finished" | "cancelled",
	) => {
		change(list, id, {
			state,
			endedAt: Date.now(),
			endsAt: undefined,
			remainingMs: undefined,
		});
		const ended = list.timers
			.filter((t) => t.endedAt !== undefined)
			.sort((a, b) => a.endedAt! - b.endedAt!);
		if (ended.length <= ARCHIVED) return;
		list.timers = list.timers.filter((t) => t !== ended[0]);
		publish();
	};
	const left = (t: ListedTimer) =>
		t.state === "running" ? t.endsAt! - Date.now() : (t.remainingMs ?? 0);
	const isActive = (t: ListedTimer) =>
		t.state === "running" || t.state === "paused";

	/** What anyone can do with a list, by its ID. */
	const on = (id: string) => {
		const list = lists[id]!;
		const find = (timer: string) => {
			const t = list.timers.find((one) => one.id === timer);
			if (!t) throw new PluginError("unknown-timer", "No such timer");
			return t;
		};
		return {
			list,
			start(durationMs: number, name?: string) {
				const timer = `T${++made}`;
				list.timers.push({
					id: timer,
					...(name ? { name } : {}),
					state: "running",
					durationMs,
					createdAt: Date.now(),
					endsAt: Date.now() + durationMs,
				});
				change(list, timer, {});
				return timer;
			},
			pause(timer: string) {
				const t = find(timer);
				if (t.state !== "running") return;
				change(list, timer, {
					state: "paused",
					remainingMs: left(t),
					endsAt: undefined,
				});
			},
			resume(timer: string) {
				const t = find(timer);
				if (t.state !== "paused") return;
				change(list, timer, {
					state: "running",
					endsAt: Date.now() + left(t),
					remainingMs: undefined,
				});
			},
			extend(timer: string, byMs: number) {
				const t = find(timer);
				if (!isActive(t)) return;
				const ms = left(t) + byMs;
				if (ms <= 0) return over(list, timer, "finished");
				change(list, timer, {
					...(t.state === "running"
						? { endsAt: Date.now() + ms }
						: { remainingMs: ms }),
					totalMs: Math.max(
						t.totalMs ?? t.durationMs,
						Math.ceil(ms / 1000) * 1000,
					),
				});
			},
			cancel(timer: string) {
				if (isActive(find(timer))) over(list, timer, "cancelled");
			},
			remove(timer: string) {
				list.timers = list.timers.filter((t) => t.id !== timer);
				clearTimeout(ends.get(timer));
				publish();
			},
			rings(ringing: boolean | undefined) {
				list.ringing = ringing;
				publish();
			},
			/** The one there is, or the one of a name. */
			only: (name?: string) =>
				list.timers.filter(
					(t) => isActive(t) && (name === undefined || t.name === name),
				)[0]!,
			/** Each as "name state seconds". */
			shown: () =>
				list.timers
					.filter(isActive)
					.map(
						(t) => `${t.name ?? "-"} ${t.state} ${Math.round(left(t) / 1000)}`,
					),
		};
	};

	/** How the next requests go: they get through or not, and so does what is answered. */
	let fate: Array<"refused" | "unheard" | "unanswered" | "slow"> = [];
	const run =
		(name: string, act: (args: Record<string, unknown>) => unknown) =>
		async (args: unknown) => {
			const {
				list: _list,
				timer: _timer,
				...rest
			} = args as object & {
				list: string;
				timer?: string;
			};
			const said = Object.values(rest).map((v) =>
				typeof v === "number" ? Math.round(v / 1000) : v,
			);
			asked.push([name, ...said].join(" "));
			if (asked.length >= ENDLESS) await new Promise(() => {});
			const how = fate.shift();
			if (how === "slow") await new Promise((r) => setTimeout(r, SLOW_MS));
			if (how === "refused") throw new PluginError("refused", "Not that one");
			if (!reached || how === "unheard")
				throw new PluginError("unavailable", "not connected");
			const result = act(args as Record<string, unknown>);
			if (how === "unanswered")
				throw new PluginError("unavailable", "connection lost");
			return result;
		};
	const target = (args: Record<string, unknown>) => ({
		at: on(String(args.list)),
		timer: String(args.timer),
	});

	return {
		on,
		/** What it was asked to do, as "command arguments", with times in seconds. */
		asked,
		definition: (): PluginDefinition => ({
			pluginId: "home",
			version: "1",
			provides: ["timers"],
			commands: {
				"timers.start": run("start", (args) => ({
					id: on(String(args.list)).start(
						Number(args.durationMs),
						args.name as string | undefined,
					),
				})),
				"timers.pause": run("pause", (args) => {
					const { at, timer } = target(args);
					at.pause(timer);
				}),
				"timers.resume": run("resume", (args) => {
					const { at, timer } = target(args);
					at.resume(timer);
				}),
				"timers.extend": run("extend", (args) => {
					const { at, timer } = target(args);
					at.extend(timer, Number(args.byMs));
				}),
				"timers.cancel": run("cancel", (args) => {
					const { at, timer } = target(args);
					at.cancel(timer);
				}),
				"timers.silence": run("silence", (args) =>
					target(args).at.rings(false),
				),
			},
			start(c) {
				ctx = c;
				begun += 1;
				publish();
			},
		}),
		/** Nobody can be reached, though everything there goes on. */
		cutOff() {
			reached = false;
			publish();
		},
		back() {
			reached = true;
			begun += 1;
			publish();
		},
		/** It starts anew, and has forgotten every timer. */
		forget() {
			for (const list of Object.values(lists)) {
				for (const { id } of list.timers) clearTimeout(ends.get(id));
				list.timers = [];
			}
		},
		next: (...how: typeof fate) => void (fate = how),
	};
}

/** What happens is done, and answered. */
export const settle = () => vi.advanceTimersByTimeAsync(1);

/** A hub with an assistant, whose satellite in the kitchen has a list. */
export async function kitchen(
	settings: Settings = {},
	options: CoreOptions = {},
	home = timerLists({
		kitchen: {
			name: "Kitchen",
			satellite: "sat-1",
			ringing: false,
			...settings,
		},
		hall: { name: "Hall", satellite: "sat-2", ringing: false },
	}),
) {
	const voice = assistant();
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			home: home.definition,
			assistant: voice.definition,
		}),
		...options,
	});
	addPlugin(core, "home");
	addPlugin(core, "assistant");
	await settle();
	voice.has("sat-1");
	await settle();
	return { core, home, voice, list: home.on("kitchen"), ...use(core) };
}

/** What someone does at a hub's panel, and sees there. */
export function use(core: Core) {
	const timers = () => Object.values(core.state.get("timers.items"));
	const at = (label?: string): Timer =>
		timers().find((t) => label === undefined || t.label === label)!;
	const invoke = async (commandId: string, args: object) => {
		const r = await core.invoke(commandId, args, ui);
		if (r.status !== "ok") throw new Error(JSON.stringify(r));
		await settle();
	};
	return {
		timers,
		at,
		start: (minutes: number, label?: string) =>
			invoke("timer.start", {
				durationMs: minutes * 60_000,
				...(label ? { label } : {}),
			}),
		press: (what: "pause" | "resume" | "cancel" | "dismiss", label?: string) =>
			invoke(`timer.${what}`, { timerId: at(label).id }),
		more: (minutes: number, label?: string) =>
			invoke("timer.extend", {
				timerId: at(label).id,
				byMs: minutes * 60_000,
			}),
		/** Each as "label state seconds". */
		shown: () =>
			timers().map((t) => {
				const ms =
					t.state === "running" ? t.endsAt! - Date.now() : (t.remainingMs ?? 0);
				return `${t.label ?? "-"} ${t.state} ${Math.round(ms / 1000)}`;
			}),
		source: () => core.state.get("timers.source"),
	};
}

export const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
export const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
