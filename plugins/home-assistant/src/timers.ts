/**
 * Timer lists as the `timers` capability (ADR-049; docs/plugins/home-assistant.md#timer-lists): Home
 * Assistant's `timer_list` entities, which its voice satellites have.
 *
 * A list is followed by a subscription of its own, which gives its timers and then each change. When
 * its entity was away, such as while Home Assistant started or its satellite was loaded again, the
 * list has begun anew: what was subscribed to before stays silent for ever, so it is followed anew.
 *
 * Home Assistant says how long a timer has left at the moment it sends that, so nothing here depends on
 * the two clocks being the same.
 */
import { randomUUID } from "node:crypto";
import {
	PluginError,
	TIMERS_LIMITS,
	type ListedTimer,
	type ListedTimerState,
	type TimerAdded,
	type TimerList,
	type TimerListCommandArgs,
	type TimerListCommandId,
	type TimersState,
} from "@skyhold/sdk";
import type { RegistryEntry } from "./entities";

const DOMAIN = "timer_list.";

/** `TimerListEntityFeature` flags (homeassistant/components/timer_list/const.py). */
export const TIMER_LIST_FEATURES = {
	create: 1,
	pause: 2,
	cancel: 4,
	addTime: 8,
} as const;
/** The hub's timers can do all of this, so a list that cannot is of no use to it. */
const NEEDED = Object.values(TIMER_LIST_FEATURES).reduce((a, b) => a | b, 0);

/** Its voice satellite keeps its own timers, and rings for them without Home Assistant. */
const KEEPS_OWN = {
	manufacturer: "Open Home Foundation",
	model: "Linux Voice Assistant",
};
/** The switch that is on while a satellite rings, and stops it when turned off. */
const BELL = "timer ringing";

/** A refused subscription is tried again after this long, when nothing says sooner that it may be. */
const RETRY_MS = 10_000;
/** The registries are read again once nothing has changed in them for this long. */
const READ_AFTER_MS = 1_000;
/** Less of a difference than this comes from how long messages take. */
const SAME_MS = 1_000;

export interface HaDevice {
	id: string;
	area_id?: string | null;
	name?: string | null;
	name_by_user?: string | null;
	manufacturer?: string | null;
	model?: string | null;
}

export interface HaTimer {
	timer_id: string;
	name?: string | null;
	status: "active" | "paused" | "finished" | "cancelled";
	/** Durations are in seconds. */
	created_duration: number;
	total_duration?: number;
	remaining: number;
	created_at: string;
	finishes_at?: string | null;
	paused_remaining?: number | null;
	ended_at?: string | null;
}

export type HaTimerEvent =
	| { type: "timers"; timers: HaTimer[] }
	| { type: "change"; event_type: string; timer: HaTimer };

/** An entity's state, as far as it matters here. */
interface State {
	state: string;
	attributes: Record<string, unknown>;
}

export interface TimerListsSources {
	connected: () => boolean;
	/** Follow an entity's list. Refused while Home Assistant does not have it. */
	subscribe: (
		entity: string,
		on: (event: HaTimerEvent) => void,
	) => Promise<() => unknown>;
	call: (
		domain: "timer_list" | "switch",
		service: string,
		data: Record<string, unknown>,
		entity: string,
		answers?: boolean,
	) => Promise<unknown>;
	registries: () => Promise<{ entries: RegistryEntry[]; devices: HaDevice[] }>;
	publish: (state: TimersState) => void;
	log: (
		level: "info" | "warn",
		message: string,
		fields?: Record<string, unknown>,
	) => void;
}

interface Followed {
	state: State;
	/** What Home Assistant calls the entity. */
	label: string;
	available: boolean;
	timers: Map<string, ListedTimer>;
	live: boolean;
	since: string;
	/** What it is followed with; what comes from another is out of date. */
	following?: { stop?: () => unknown };
	retry?: ReturnType<typeof setTimeout>;
}

/** What the registries say of a list. */
interface Owner {
	name?: string;
	satellite?: string;
	keepsOwn?: boolean;
	bell?: string;
}

const STATES: Record<HaTimer["status"], ListedTimerState> = {
	active: "running",
	paused: "paused",
	finished: "finished",
	cancelled: "cancelled",
};

const sameText = (a: string | null | undefined, b: string) =>
	(a ?? "").trim().toLowerCase() === b.toLowerCase();

/** Whose each list is, by its entity. */
export function listOwners(
	entries: readonly RegistryEntry[],
	devices: readonly HaDevice[],
): Map<string, Owner> {
	const byId = new Map(devices.map((d) => [d.id, d]));
	return new Map(
		entries
			.filter((e) => e.entity_id.startsWith(DOMAIN))
			.map((e) => {
				const device = byId.get(e.device_id ?? "");
				if (!device) return [e.entity_id, {}];
				const name = (device.name_by_user || device.name || "").trim();
				const bell = entries.find(
					(other) =>
						other.device_id === device.id &&
						other.entity_id.startsWith("switch.") &&
						!other.disabled_by &&
						sameText(other.original_name, BELL),
				)?.entity_id;
				const keepsOwn =
					sameText(device.manufacturer, KEEPS_OWN.manufacturer) &&
					sameText(device.model, KEEPS_OWN.model);
				return [
					e.entity_id,
					{
						...(name ? { name } : {}),
						satellite: device.id,
						...(keepsOwn ? { keepsOwn } : {}),
						...(bell ? { bell } : {}),
					},
				];
			}),
	);
}

/**
 * How far this computer's clock is ahead of Home Assistant's, when a timer that came at `at` tells it:
 * one that runs finishes in as long as it has left, and one that has just ended did so now.
 */
function clockAhead(t: HaTimer, at: number, isNew: boolean): number | null {
	const theirs =
		t.status === "active"
			? Date.parse(t.finishes_at ?? "") - t.remaining * 1000
			: isNew
				? Date.parse(t.ended_at ?? "")
				: Number.NaN;
	return Number.isFinite(theirs) ? at - theirs : null;
}

const ms = (seconds: unknown): number | null =>
	typeof seconds === "number" && Number.isFinite(seconds)
		? Math.max(0, Math.round(seconds * 1000))
		: null;

/** A timer as it came at `at`, or null when it cannot be used. */
export function listedTimer(
	t: HaTimer,
	at: number,
	ahead: number,
	known?: ListedTimer,
): ListedTimer | null {
	const state = STATES[t.status];
	const durationMs = ms(t.created_duration);
	const left = ms(t.status === "paused" ? t.paused_remaining : t.remaining);
	if (typeof t.timer_id !== "string" || !state || durationMs === null)
		return null;
	if (left === null && (state === "running" || state === "paused")) return null;
	/** One of its times by this clock, which stays the same from one message to the next. */
	const steady = (then: number, before: number | undefined) =>
		before !== undefined && Math.abs(then - before) < SAME_MS ? before : then;
	const here = (time: string | null | undefined) => {
		const theirs = Date.parse(time ?? "");
		return Number.isFinite(theirs) ? Math.max(0, theirs + ahead) : at;
	};
	const totalMs = ms(t.total_duration);
	return {
		id: t.timer_id,
		...(t.name ? { name: t.name.slice(0, 200) } : {}),
		state,
		durationMs,
		...(totalMs !== null && totalMs > durationMs ? { totalMs } : {}),
		createdAt: known?.createdAt ?? here(t.created_at),
		...(state === "running"
			? { endsAt: steady(at + left!, known?.endsAt) }
			: {}),
		...(state === "paused" ? { remainingMs: left! } : {}),
		...(state === "finished" || state === "cancelled"
			? { endedAt: known?.endedAt ?? here(t.ended_at) }
			: {}),
	};
}

/** What Home Assistant says when it does not do something. Anything else is no answer. */
const isRefusal = (
	error: unknown,
): error is { code: string; message?: string } =>
	typeof (error as { code?: unknown } | null)?.code === "string";

type Commands = {
	[C in TimerListCommandId]: (args: unknown) => Promise<unknown>;
};

export class TimerLists {
	private readonly lists = new Map<string, Followed>();
	private owners = new Map<string, Owner>();
	private entities: Readonly<Record<string, State>> = {};
	private ahead = 0;
	private published = "";
	private reading: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly s: TimerListsSources) {}

	/** What the registries say now. */
	know(entries: readonly RegistryEntry[], devices: readonly HaDevice[]): void {
		this.owners = listOwners(entries, devices);
	}

	/** Something in them has changed: a satellite has another name, or a switch that it had not. */
	changed(): void {
		clearTimeout(this.reading);
		this.reading = setTimeout(() => {
			if (this.lists.size) this.read();
		}, READ_AFTER_MS);
	}

	/** Every state there is, whenever one has changed. */
	states(entities: Readonly<Record<string, State>>): void {
		this.entities = entities;
		for (const [id, list] of this.lists)
			if (!(id in entities)) {
				this.leave(list);
				this.lists.delete(id);
			}
		for (const id in entities)
			if (id.startsWith(DOMAIN)) this.see(id, entities[id]!);
		this.publish();
	}

	/** Home Assistant cannot be reached: the lists are as they were last. */
	disconnected(): void {
		for (const list of this.lists.values()) this.leave(list);
		this.publish();
	}

	/** It can again, and may have been started anew. */
	reconnected(): void {
		for (const [id, list] of this.lists) this.follow(id, list);
		this.changed();
	}

	stop(): void {
		clearTimeout(this.reading);
		for (const list of this.lists.values()) this.leave(list);
	}

	private see(id: string, state: State): void {
		const before = this.lists.get(id);
		if (before?.state === state) return;
		const label = String(state.attributes.friendly_name ?? id);
		const available = state.state !== "unavailable";
		const list: Followed = before ?? {
			state,
			label,
			available,
			timers: new Map(),
			live: false,
			since: "none",
		};
		if (!before && !this.owners.has(id)) this.changed();
		this.lists.set(id, Object.assign(list, { state, label, available }));
		if (available) this.follow(id, list);
		else this.leave(list);
	}

	private follow(id: string, list: Followed): void {
		if (list.following || !list.available || !this.s.connected()) return;
		clearTimeout(list.retry);
		const following: NonNullable<Followed["following"]> = {};
		list.following = following;
		const isOld = () => list.following !== following;
		this.s
			.subscribe(id, (event) => {
				if (!isOld()) this.hear(list, event);
			})
			.then(
				(stop) => {
					following.stop = stop;
					if (isOld()) unfollow(following);
				},
				(error: unknown) => {
					if (isOld()) return;
					list.following = undefined;
					this.s.log("info", "A timer list cannot be followed now", {
						list: id,
						error: isRefusal(error) ? error.code : "no answer",
					});
					list.retry = setTimeout(() => this.follow(id, list), RETRY_MS);
				},
			);
	}

	private leave(list: Followed): void {
		clearTimeout(list.retry);
		const { following } = list;
		list.following = undefined;
		list.live = false;
		if (following) unfollow(following);
	}

	private hear(list: Followed, event: HaTimerEvent): void {
		const at = Date.now();
		// One that is taken off the list may have ended long ago.
		const isNew = event.type === "change" && event.event_type !== "removed";
		const told = event.type === "timers" ? event.timers : [event.timer];
		for (const t of told) {
			const ahead = clockAhead(t, at, isNew);
			if (ahead !== null) this.ahead = ahead;
		}
		if (event.type === "timers") {
			const before = list.timers;
			list.timers = new Map();
			for (const t of told) this.keep(list, t, at, before.get(t.timer_id));
			list.since = randomUUID();
			list.live = true;
		} else if (event.event_type === "removed")
			list.timers.delete(event.timer.timer_id);
		else
			this.keep(list, event.timer, at, list.timers.get(event.timer.timer_id));
		this.publish();
	}

	private keep(
		list: Followed,
		t: HaTimer,
		at: number,
		known: ListedTimer | undefined,
	): void {
		const timer = listedTimer(t, at, this.ahead, known);
		if (timer) list.timers.set(timer.id, timer);
	}

	private read(): void {
		this.s.registries().then(
			({ entries, devices }) => {
				this.know(entries, devices);
				this.publish();
			},
			(error) =>
				this.s.log("warn", "Cannot tell whose the timer lists are", {
					error: String(error),
				}),
		);
	}

	private publish(): void {
		const lists = [...this.lists]
			.filter(([, { available, state }]) => !available || canDoAll(state))
			.slice(0, TIMERS_LIMITS.lists)
			.map(([id, list]) => this.listed(id, list));
		const state: TimersState = { version: 1, lists };
		const json = JSON.stringify(state);
		if (json === this.published) return;
		this.published = json;
		this.s.publish(state);
	}

	private listed(id: string, list: Followed): TimerList {
		const { name = list.label, bell, ...owner } = this.owners.get(id) ?? {};
		const rings = bell && this.entities[bell]?.state;
		return {
			id,
			name: name.slice(0, 200),
			live: list.live,
			since: list.since,
			...owner,
			...(rings === "on" || rings === "off" ? { ringing: rings === "on" } : {}),
			// The oldest are the ones to go without.
			timers: [...list.timers.values()].slice(-TIMERS_LIMITS.timersPerList),
		};
	}

	/** The hub's commands, by what they are here. */
	readonly commands: Commands = {
		"timers.start": async (args) => {
			const { list, durationMs, name } =
				args as TimerListCommandArgs["timers.start"];
			const answer = await this.ask(
				list,
				"create_timer",
				{ ...(name ? { name } : {}), duration: seconds(durationMs) },
				true,
			);
			const { response } = (answer ?? {}) as {
				response?: Record<string, { timer_id?: unknown } | null> | null;
			};
			const id = response?.[list]?.timer_id;
			// An entity that has just gone away does nothing, and says nothing.
			if (typeof id !== "string") throw unanswered();
			return { id } satisfies TimerAdded;
		},
		"timers.pause": (args) => this.change("pause_timer", args),
		"timers.resume": (args) => this.change("unpause_timer", args),
		"timers.cancel": (args) => this.change("cancel_timer", args),
		"timers.extend": (args) => {
			const { byMs } = args as TimerListCommandArgs["timers.extend"];
			return this.change(byMs < 0 ? "subtract_time" : "add_time", args, {
				duration: seconds(Math.abs(byMs)),
			});
		},
		"timers.silence": async (args) => {
			const { list } = args as TimerListCommandArgs["timers.silence"];
			const bell = this.owners.get(list)?.bell;
			if (!bell)
				throw new PluginError("not-supported", "Nothing here stops it ringing");
			await this.answered(this.s.call("switch", "turn_off", {}, bell));
		},
	};

	private async change(
		service: string,
		args: unknown,
		data: Record<string, unknown> = {},
	): Promise<void> {
		const { list, timer } = args as { list: string; timer: string };
		await this.ask(list, service, { timer_id: timer, ...data });
	}

	private async ask(
		list: string,
		service: string,
		data: Record<string, unknown>,
		answers = false,
	): Promise<unknown> {
		if (!this.lists.get(list)?.live) throw unanswered();
		return this.answered(
			this.s.call("timer_list", service, data, list, answers),
		);
	}

	private async answered<T>(call: Promise<T>): Promise<T> {
		try {
			return await call;
		} catch (error) {
			throw isRefusal(error)
				? new PluginError("refused", error.message ?? error.code)
				: unanswered();
		}
	}
}

/** Home Assistant may have forgotten it already, or be gone. */
const unfollow = ({ stop }: NonNullable<Followed["following"]>) =>
	void Promise.resolve(stop?.()).catch(() => undefined);

const canDoAll = ({ attributes }: State) =>
	(Number(attributes.supported_features) & NEEDED) === NEEDED;

const seconds = (duration: number) => ({ seconds: duration / 1000 });

/** The hub looks for itself what has come of it, and asks again. */
const unanswered = () =>
	new PluginError("unavailable", "Home Assistant did not answer");
