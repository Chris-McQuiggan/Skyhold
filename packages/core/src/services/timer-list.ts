/**
 * The hub's timers on a provider's list (ADR-049), such as the one that its voice satellite has in Home
 * Assistant. `timer-source.ts` says on which, if on any.
 *
 * The hub counts and rings for its timers by itself, and nothing that someone does here waits for
 * the list. This keeps the two the same: it tells the list what was done here, and does here what was done
 * there. While the list cannot be reached the hub goes on alone. Once it can, the two are compared:
 *
 * - A timer that was changed here is changed there to match. Any other follows the one there.
 * - One that was started here is added, and one that was cancelled here is cancelled there.
 * - One that is missing there was removed, unless the list has begun anew: then it was lost, and is
 *   put back. Its satellite may have it itself (`keepsOwn`): then it stays here alone, since one put back
 *   would be a second timer to it.
 *
 * Another satellite's list is not this hub's to put right. Its timers are here only while it can
 * be reached.
 *
 * Stopping a timer here quiets the satellite, and the other way round, where that can be done.
 */
import type {
	ListedTimer,
	TimerAdded,
	TimerList,
	TimerListCommandArgs,
	TimerListCommandId,
	TimersState,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import type { Logger } from "../log";
import type { InstanceStatus, PluginHost } from "../plugins/host";
import { prefixId, splitId } from "../plugins/queries";
import type { StateTree } from "../state";
import {
	timeLeft,
	type Timer,
	type TimerOrigin,
	type TimerService,
	type TimerTime,
	type TimerUse,
} from "./timers";

/** A list that the hub's timers are kept on. */
export interface TimerListInUse {
	/** Its ID here: the provider's instance, then its own. */
	id: string;
	name: string;
	/** It is that of this hub's own satellite, so the hub keeps its timers when the list is lost. */
	own: boolean;
}

/** Where a timer of the hub's is on a list, or is to be. */
interface Place {
	list: string;
	/** Its ID there, once that is known. */
	id?: string;
	/** What the list's `since` was when the timer was last seen there. */
	since?: string;
	/** The list was asked to add it, and it has not been seen there since. */
	asked?: { at: number; since: string; durationMs: number; name?: string };
	/** How often it was asked to in vain, since it began. */
	tried?: { since: string; times: number };
	/** It was changed here, which the list has not been told. */
	changed?: true;
	/** It is here alone: its satellite has it itself, or the list did not take it. */
	apart?: true;
	/** Someone cancelled it here, and it is to be cancelled there. */
	cancel?: true;
}

export interface TimerListDocument {
	use: TimerListInUse | null;
	/** By the timer's ID here. */
	placed: Record<string, Place>;
	/** Those that are over here. */
	past: Place[];
}

/** A list as it is now, with the instance that provides it. */
export type KnownTimerList = TimerList & { provider: string };

/** Less of a difference than this comes from the way that the times are counted. */
const SAME_MS = 1_500;
/**
 * A timer that has no longer than this left is about to finish. One that has finished here is about to
 * there then, and one that is not there yet is not added for it.
 */
const FINISHING_MS = 5_000;
/** How long what was asked for may take to show on the list, and a timer that was to be added. */
const SHOWN_WITHIN_MS = 10_000;
const ADDED_WITHIN_MS = 30_000;
/** How far apart two times may be of when a timer was made: the clocks may differ. */
const SAME_MOMENT_MS = 60_000;
/** A timer that is new here is not rung for when it finished there longer ago than this. */
const LATE_MS = 60_000;
/** The timers of another satellite's list stay for this long when that cannot be reached. */
const OTHERS_STAY_MS = 30_000;
/** A satellite that has rung for this long stops by itself, usually after a quarter of an hour. */
const GIVES_UP_MS = 14.5 * 60_000;
/** One that starts to ring this soon after its timer was stopped here comes late. */
const LATE_RING_MS = 5_000;
/** How soon a satellite is quiet once it was asked to be. */
const QUIET_WITHIN_MS = 10_000;
/** How often the list is asked for the same thing before it has its way. */
const TRIES = 6;
const MAX_PAST = 100;

/** What the host answers when nobody knows what came of the request; a provider's code is `unavailable`. */
const UNANSWERED = new Set([
	"not connected",
	"connection lost",
	"timeout",
	"unknown instance",
	"send failed",
]);

/** Whether an instance runs, rather than waiting to be started again. */
const isUp = (status: InstanceStatus | undefined): boolean =>
	(status?.status === "ok" || status?.status === "degraded") &&
	status.nextAttemptAt === undefined;

const isOver = (t: ListedTimer) =>
	t.state === "finished" || t.state === "cancelled";

/** A listed timer's time, for the hub's own. */
const timeOf = (t: ListedTimer, now: number): TimerTime => ({
	state: t.state === "cancelled" ? "finished" : t.state,
	...((t.totalMs ?? 0) > t.durationMs ? { totalMs: t.totalMs } : {}),
	...(t.state === "running" ? { endsAt: t.endsAt } : {}),
	...(t.state === "paused" ? { remainingMs: t.remainingMs } : {}),
	...(isOver(t) ? { endsAt: t.endedAt ?? now } : {}),
});

/** How a satellite rings, as far as was seen. */
interface Bell {
	/** Since when it rings, and when it was last known to. */
	since?: number;
	last: number;
	/** Whether the list could be reached when it was last looked at. */
	live: boolean;
	/** When it was last asked to be quiet. */
	hushed?: number;
	/** Until when it is to be made quiet if it starts. */
	late?: number;
}

export interface ListedTimersSources {
	state: StateTree;
	clock: Clock;
	log: Logger;
	timers: TimerService;
	plugins: Pick<PluginHost, "command">;
}

export class ListedTimers {
	private use: TimerListInUse | null = null;
	private readonly placed = new Map<string, Place>();
	private past: Place[] = [];
	/** What the list is being asked about. */
	private readonly asking = new Set<Place>();
	/** What it was last asked about a timer: how that was before, when, and how often in vain. */
	private readonly sent = new WeakMap<
		Place,
		{ before: string; since: string; at: number; tries: number }
	>();
	private readonly bells = new Map<string, Bell>();
	/** What the hub knows beside it of another list's timers, for when they are back. */
	private readonly others = new Map<
		string,
		{ label?: string; origin: TimerOrigin }
	>();
	private awaySince: number | undefined;
	private planned = false;
	private disposed = false;
	private check: { handle: unknown; at: number } | undefined;
	private saved = "";
	private onChange: (() => void) | null = null;
	private readonly unsubscribe: Array<() => void>;

	constructor(private readonly s: ListedTimersSources) {
		s.timers.onUse = (timer, what) => this.note(timer, what);
		this.unsubscribe = ["plugins.merged.timers", "plugins.instances"].map(
			(path) =>
				s.state.subscribe(path, () => this.plan(), { immediate: false }),
		);
	}

	setPersistence(onChange: () => void): void {
		this.onChange = onChange;
	}

	restore(doc: TimerListDocument | undefined): void {
		if (!doc || typeof doc !== "object") return;
		const isPlace = (p: unknown): p is Place =>
			!!p && typeof (p as Place).list === "string";
		this.use = typeof doc.use?.id === "string" ? doc.use : null;
		for (const [id, place] of Object.entries(doc.placed ?? {}))
			if (isPlace(place) && this.s.timers.get(id)) this.placed.set(id, place);
		this.past = (Array.isArray(doc.past) ? doc.past : []).filter(isPlace);
		this.plan();
	}

	document(): TimerListDocument {
		return {
			use: this.use,
			placed: Object.fromEntries(this.placed),
			past: this.past,
		};
	}

	dispose(): void {
		this.disposed = true;
		for (const off of this.unsubscribe) off();
		this.s.clock.clearTimeout(this.check?.handle);
	}

	/** The list that the timers are kept on, or null. */
	inUse(): TimerListInUse | null {
		return this.use;
	}

	/** Every list that there is. One whose provider does not run cannot be reached. */
	lists(): KnownTimerList[] {
		const instances = this.s.state.get("plugins.instances") ?? {};
		return Object.values(
			this.s.state.get("plugins.merged.timers") ?? {},
		).flatMap(({ provider, data }) =>
			(data as TimersState).lists.map((list) => ({
				...list,
				provider,
				live: list.live && isUp(instances[provider]),
			})),
		);
	}

	/**
	 * Keep the timers on this list from now on, or on none. Those of the hub's own list come along
	 * with the time they have left; those of another satellite's stay where they are.
	 */
	keepOn(next: TimerListInUse | null): void {
		const before = this.use;
		this.use = next;
		if (before?.id !== next?.id)
			for (const timer of this.s.timers.list()) {
				// It rings, here and there, until someone stops it.
				if (timer.state === "finished") continue;
				const place = this.placed.get(timer.id);
				this.placed.delete(timer.id);
				if (place?.id !== undefined && !before?.own) {
					this.s.timers.letGo(timer.id);
					continue;
				}
				if (place) this.leave(place, true);
				if (next) this.placed.set(timer.id, { list: next.id });
			}
		this.plan();
	}

	/** Someone used a timer here. */
	private note(timer: Timer, what: TimerUse): void {
		if (what === "started") {
			if (this.use) this.placed.set(timer.id, { list: this.use.id });
			return this.plan();
		}
		const place = this.placed.get(timer.id);
		if (!place) return;
		if (what === "changed") place.changed = true;
		else {
			const rang = timer.state === "finished";
			this.placed.delete(timer.id);
			// One that has rung is over there too, unless the list was still to hear of it.
			this.leave(place, !rang || !!place.changed || place.id === undefined);
			if (rang && !this.ringingOn(place.list).length)
				this.quiet(
					place.list,
					this.now() - (timer.endsAt ?? 0) < QUIET_WITHIN_MS,
				);
		}
		this.plan();
	}

	/** A timer that is over here may still be on its list. */
	private leave(place: Place, cancel: boolean): void {
		if (place.id === undefined && !place.asked) return;
		if (cancel) place.cancel = true;
		this.past.push(place);
	}

	private now(): number {
		return this.s.clock.now();
	}

	/** Look at how things are, once whatever goes on now is done. */
	private plan(): void {
		if (this.planned) return;
		this.planned = true;
		queueMicrotask(() => {
			this.planned = false;
			if (!this.disposed) this.settle();
		});
	}

	/** Look again after this long, or sooner. */
	private checkIn(ms: number): void {
		const at = this.now() + ms;
		if (this.check && this.check.at <= at) return;
		this.s.clock.clearTimeout(this.check?.handle);
		this.check = {
			at,
			handle: this.s.clock.setTimeout(() => {
				this.check = undefined;
				this.settle();
			}, ms),
		};
	}

	/** Whether this long has passed since then. If not, it is looked at again when it has. */
	private passed(since: number, ms: number): boolean {
		const left = since + ms - this.now();
		if (left > 0) this.checkIn(left);
		return left <= 0;
	}

	private settle(): void {
		const lists = this.lists();
		this.letOthersGo(lists);
		for (const list of lists) {
			if (list.live) {
				this.past = this.past.filter(
					(place) => place.list !== list.id || !this.isDone(place, list),
				);
				for (const [id, place] of [...this.placed]) {
					const timer = this.s.timers.get(id);
					if (!timer) this.placed.delete(id);
					else if (place.list === list.id) this.compare(timer, place, list);
				}
				if (list.id === this.use?.id) this.take(list);
			}
			this.hear(list);
		}
		while (this.past.length > MAX_PAST) this.past.shift();
		const doc = JSON.stringify(this.document());
		if (doc === this.saved) return;
		this.saved = doc;
		this.onChange?.();
	}

	/** Make a timer here and the one there the same. */
	private compare(timer: Timer, place: Place, list: KnownTimerList): void {
		if (this.asking.has(place)) return;
		if (place.apart) {
			// It could not be added, which may be otherwise now that the list was away.
			if (!place.tried || place.tried.since === list.since) return;
			delete place.apart;
		}
		if (place.id === undefined) {
			if (!this.isSettled(place, list)) return;
			if (place.id === undefined) return this.add(timer, place, list);
		}
		const theirs = this.seen(place, list);
		if (!theirs) return this.missing(timer, place, list);
		const { timers } = this.s;
		if (theirs.state === "cancelled") {
			this.placed.delete(timer.id);
			this.leave(place, false);
			return timers.end(timer.id);
		}
		const now = this.now();
		if (theirs.state === "finished") {
			if (timer.state === "finished") return;
			if (!place.changed || isFinishing(timer, now)) {
				delete place.changed;
				return timers.follow(timer.id, timeOf(theirs, now));
			}
			// It was given more time here, too late for the one there.
			this.leave(place, false);
			const again: Place = { list: list.id };
			this.placed.set(timer.id, again);
			this.quiet(list.id, true);
			return this.add(timer, again, list);
		}
		if (timer.state === "finished") {
			if (isFinishing(theirs, now)) return;
			if (!place.changed) return timers.follow(timer.id, timeOf(theirs, now));
			// It has rung here for what was done here, so nothing is left of it there.
			this.leave(place, true);
			this.placed.set(timer.id, { list: list.id, apart: true });
			return this.plan();
		}
		const by = timeLeft(timer, now) - timeLeft(theirs, now);
		const same = timer.state === theirs.state && Math.abs(by) < SAME_MS;
		if (!place.changed) {
			if (!same) timers.follow(timer.id, timeOf(theirs, now));
			return;
		}
		const told = !same && this.mayAsk(place, theirs, list);
		if (told === "wait") return;
		if (!told) {
			delete place.changed;
			this.sent.delete(place);
			if (!same) timers.follow(timer.id, timeOf(theirs, now));
			return;
		}
		const which = { timer: idThere(theirs.id) };
		if (timer.state !== theirs.state)
			this.ask(
				place,
				list,
				timer.state === "paused" ? "timers.pause" : "timers.resume",
				which,
			);
		else
			this.ask(place, list, "timers.extend", {
				...which,
				byMs: Math.round(by),
			});
	}

	/** The timer there, which is then known to be. */
	private seen(place: Place, list: KnownTimerList): ListedTimer | undefined {
		const theirs = list.timers.find(({ id }) => id === place.id);
		if (theirs) {
			place.since = list.since;
			delete place.asked;
			delete place.tried;
		}
		return theirs;
	}

	/** Add a timer to the list, with the length it was set to: how much is left is told after that. */
	private add(timer: Timer, place: Place, list: KnownTimerList): void {
		if (timer.state === "finished" || isFinishing(timer, this.now())) return;
		const { since } = list;
		const times = place.tried?.since === since ? place.tried.times : 0;
		if (times >= TRIES) {
			this.s.log.warn("A timer cannot be added to its list", { list: list.id });
			place.apart = true;
			return;
		}
		place.tried = { since, times: times + 1 };
		const { durationMs, label } = timer;
		const named = label ? { name: nameThere(label) } : {};
		place.asked = { at: this.now(), since, durationMs, ...named };
		this.ask(
			place,
			list,
			"timers.start",
			{ durationMs, ...named },
			(added) => {
				const id = (added as TimerAdded | undefined)?.id;
				// Without an answer to go by, it is looked for on the list.
				if (typeof id !== "string") return;
				place.id = prefixId(list.provider, id);
				place.changed = true;
			},
			() => {
				delete place.asked;
				delete place.tried;
				place.apart = true;
			},
		);
	}

	/**
	 * Whether it is known by now if a timer was added that the list was asked to add. The answer may
	 * be lost with the connection, so the timer is looked for by what it is. Of several that are alike,
	 * those that are here come before those that are over: one of these would be cancelled there.
	 */
	private isSettled(place: Place, list: KnownTimerList): boolean {
		const { asked } = place;
		if (!asked) return true;
		const isAlike = (t: { name?: string; durationMs: number }) =>
			(t.name ?? "") === (asked.name ?? "") &&
			Math.abs(t.durationMs - asked.durationMs) < 1_000;
		const alike = [...this.placed.values(), ...this.past].filter(
			(p) =>
				p.list === list.id && p.id === undefined && p.asked && isAlike(p.asked),
		);
		// What is there may be the one that is being added now.
		if (alike.some((p) => this.asking.has(p))) return false;
		const added = list.timers.filter(
			(t) =>
				isAlike(t) &&
				Math.abs(t.createdAt - asked.at) < SAME_MOMENT_MS &&
				!this.isKnown(t.id),
		)[alike.indexOf(place)];
		if (added) {
			place.id = added.id;
			place.changed = true;
		} else if (
			asked.since === list.since &&
			!this.passed(asked.at, ADDED_WITHIN_MS)
		)
			return false;
		else delete place.asked;
		return true;
	}

	/** A timer is not on its list any longer. */
	private missing(timer: Timer, place: Place, list: KnownTimerList): void {
		if (this.isComing(place, list)) return;
		const removed = !place.asked && place.since === list.since;
		// It rings until someone stops it, whatever its list keeps of it.
		if (removed && timer.state === "finished") return;
		if (removed) {
			this.placed.delete(timer.id);
			return this.s.timers.end(timer.id);
		}
		if (timer.state !== "finished" && !this.isOwn(list)) {
			this.placed.delete(timer.id);
			return this.s.timers.letGo(timer.id);
		}
		const lost: Place = { list: list.id };
		if (list.keepsOwn || timer.state === "finished") lost.apart = true;
		else if (place.tried) lost.tried = place.tried;
		this.placed.set(timer.id, lost);
		if (!lost.apart) this.add(timer, lost, list);
	}

	/** Its ID was told, and it is not on the list yet. */
	private isComing({ asked }: Place, list: KnownTimerList): boolean {
		return (
			!!asked &&
			asked.since === list.since &&
			!this.passed(asked.at, SHOWN_WITHIN_MS)
		);
	}

	private isOwn(list: KnownTimerList): boolean {
		return this.use?.id !== list.id || this.use.own;
	}

	/** Whether there is nothing left to do about one that is over here, nor to know of it. */
	private isDone(place: Place, list: KnownTimerList): boolean {
		if (this.asking.has(place)) return false;
		if (place.id === undefined) {
			if (!this.isSettled(place, list)) return false;
			if (place.id === undefined) return true;
		}
		const theirs = this.seen(place, list);
		if (!theirs) return !this.isComing(place, list);
		if (isOver(theirs)) {
			delete place.cancel;
			return false;
		}
		// It was stopped here, and is one of the hub's again when it was given more time there.
		if (!place.cancel) return !isFinishing(theirs, this.now());
		const may = this.mayAsk(place, theirs, list);
		if (may === true)
			this.ask(place, list, "timers.cancel", { timer: idThere(theirs.id) });
		return may === false;
	}

	/** Make those that are new on the list timers of the hub. */
	private take(list: KnownTimerList): void {
		const all = [...this.placed.values(), ...this.past];
		// One of them may be what the list was asked to add.
		if (all.some((p) => p.list === list.id && p.asked && !p.id)) return;
		const now = this.now();
		for (const theirs of list.timers) {
			if (this.isKnown(theirs.id)) continue;
			const place: Place = { list: list.id, id: theirs.id, since: list.since };
			const rings =
				now - (theirs.endedAt ?? now) < LATE_MS && list.ringing !== false;
			if (
				theirs.state === "cancelled" ||
				(theirs.state === "finished" && !rings)
			) {
				this.past.push(place);
				continue;
			}
			const known = this.others.get(theirs.id);
			const label = known ? known.label : this.nameHere(theirs.name);
			const id = this.s.timers.adopt(
				{
					...(label ? { label } : {}),
					...(known ? { origin: known.origin } : {}),
					durationMs: theirs.durationMs,
					createdAt: theirs.createdAt,
					...timeOf(theirs, now),
				},
				`timers:${list.provider}`,
				{ remember: now - theirs.createdAt < LATE_MS, isNew: !known },
			);
			this.placed.set(id, place);
		}
		// Those that are not back by now were over.
		this.others.clear();
	}

	/** What it is called here. One that was said, such as "eggs", comes without its capital. */
	private nameHere(name = ""): string {
		const [first = "", ...rest] = name.trim();
		const { locale } = this.s.state.get("settings.core");
		return (first.toLocaleUpperCase(locale) + rest.join("")).slice(0, 40);
	}

	private isKnown(id: string): boolean {
		return [...this.placed.values(), ...this.past].some((p) => p.id === id);
	}

	/** Another satellite's timers go when their list has not been there for a while. */
	private letOthersGo(lists: KnownTimerList[]): void {
		const { use } = this;
		if (!use || use.own || lists.some((l) => l.id === use.id && l.live)) {
			this.awaySince = undefined;
			return;
		}
		this.awaySince ??= this.now();
		if (!this.passed(this.awaySince, OTHERS_STAY_MS)) return;
		for (const [id, place] of [...this.placed]) {
			const timer = this.s.timers.get(id);
			if (
				place.list !== use.id ||
				place.id === undefined ||
				!timer ||
				timer.state === "finished"
			)
				continue;
			const { label, origin } = timer;
			this.others.set(place.id, { ...(label ? { label } : {}), origin });
			this.placed.delete(id);
			this.s.timers.letGo(id);
		}
	}

	/** The timers that ring here and at the list's satellite. */
	private ringingOn(list: string): Array<[Timer, Place]> {
		return [...this.placed].flatMap(([id, place]) => {
			const timer = this.s.timers.get(id);
			return place.list === list &&
				(place.id !== undefined || place.apart) &&
				timer?.state === "finished"
				? [[timer, place] as [Timer, Place]]
				: [];
		});
	}

	/**
	 * Hear whether the satellite rings. One that stops was stopped by someone, so what rang then is
	 * stopped here too, unless the hub had asked for it, or it has rung for so long that it gave up.
	 */
	private hear(list: KnownTimerList): void {
		const now = this.now();
		let bell = this.bells.get(list.id);
		if (!bell) this.bells.set(list.id, (bell = { last: 0, live: false }));
		if (bell.since !== undefined && bell.live) bell.last = now;
		bell.live = list.live;
		if (!list.live || list.ringing === undefined) return;
		if (list.ringing) {
			bell.since ??= now;
			bell.last = now;
			if (now < (bell.late ?? 0) && !this.ringingOn(list.id).length)
				this.hush(list, bell);
			return;
		}
		const { since, last, hushed } = bell;
		if (since === undefined) return;
		delete bell.since;
		delete bell.hushed;
		if (
			now - since >= GIVES_UP_MS ||
			(hushed !== undefined && now - hushed < QUIET_WITHIN_MS)
		)
			return;
		for (const [timer, place] of this.ringingOn(list.id)) {
			// One that finished since it was last heard was not there to be stopped.
			if ((timer.endsAt ?? 0) > last) continue;
			this.placed.delete(timer.id);
			this.leave(place, false);
			this.s.timers.end(timer.id);
		}
	}

	/** Nothing rings here any longer, so the satellite is not to either, nor to start. */
	private quiet(id: string, startsLate: boolean): void {
		const list = this.lists().find((l) => l.id === id);
		const bell = this.bells.get(id);
		if (!list || !bell) return;
		if (startsLate) bell.late = this.now() + LATE_RING_MS;
		if (list.live && list.ringing) this.hush(list, bell);
	}

	private hush(list: KnownTimerList, bell: Bell): void {
		bell.hushed = this.now();
		delete bell.late;
		this.ask(undefined, list, "timers.silence", {});
	}

	/**
	 * Whether the list may be asked about a timer: not while it may show what it was asked before, and
	 * not for ever in vain.
	 */
	private mayAsk(
		place: Place,
		theirs: ListedTimer,
		list: KnownTimerList,
	): boolean | "wait" {
		const before = JSON.stringify(theirs);
		const sent = this.sent.get(place);
		if (
			sent?.before === before &&
			sent.since === list.since &&
			!this.passed(sent.at, SHOWN_WITHIN_MS)
		)
			return "wait";
		const tries = sent?.tries ?? 0;
		if (tries >= TRIES) {
			this.s.log.warn("A timer on a list stays as it is", { list: list.id });
			return false;
		}
		this.sent.set(place, {
			before,
			since: list.since,
			at: this.now(),
			tries: tries + 1,
		});
		return true;
	}

	/** Ask the list's provider, and look at how things are once it has answered. */
	private ask<C extends TimerListCommandId>(
		about: Place | undefined,
		list: KnownTimerList,
		command: C,
		args: Omit<TimerListCommandArgs[C], "list">,
		done: (result: unknown) => void = () => {},
		refused: () => void = () => {},
	): void {
		if (about) this.asking.add(about);
		void this.s.plugins
			.command(list.provider, command, { list: idThere(list.id), ...args })
			.then(({ result, error }) => {
				if (about) this.asking.delete(about);
				if (!error) done(result);
				else {
					const { message, data } = error;
					this.s.log.warn("A timer list did not do what it was asked", {
						list: list.id,
						command,
						message,
					});
					if (data?.code !== "unavailable" && !UNANSWERED.has(message))
						refused();
				}
				this.plan();
			});
	}
}

/** Its provider's own ID for it. */
const idThere = (id: string): string => splitId(id)?.id ?? id;

/**
 * What a timer goes by on its list, where people ask for it by that: what it is for, without which of
 * the timers for it this is ("Pie · 4").
 */
const nameThere = (label: string): string => label.split(" · ", 1)[0]!;

const isFinishing = (t: ListedTimer | Timer, now: number): boolean =>
	t.state === "running" && timeLeft(t, now) <= FINISHING_MS;
