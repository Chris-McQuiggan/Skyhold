/**
 * Following what an entity of Home Assistant's pushes by a subscription of its own: the items of a
 * to-do list, a forecast, the timers on a list.
 *
 * Such a subscription is to the entity as it was loaded then. When it was away, such as while Home
 * Assistant started or the integration behind it was loaded again, what was subscribed to before
 * stays silent for ever. So it is followed anew whenever its entity is back.
 */

import { errorText } from "./mapping";

/** One that was refused is asked for again after this long, when nothing says sooner that it may be had. */
const RETRY_MS = 10_000;
/** A refusal is told once it was refused this often in a row. Before that, it may only be starting. */
const TOLD_AT = 3;

export interface FollowingSources<E> {
	connected: () => boolean;
	/** Refused while Home Assistant does not have the entity. */
	subscribe: (on: (event: E) => void) => Promise<() => unknown>;
	hear: (event: E) => void;
	refused: (why: string) => void;
}

interface Subscription {
	/** Known once it was accepted. */
	stop?: () => unknown;
}

export class Following<E> {
	private available = false;
	/** What it is followed with; what comes from another is out of date. */
	private current: Subscription | undefined;
	private retry: ReturnType<typeof setTimeout> | undefined;
	private refusals = 0;

	constructor(private readonly s: FollowingSources<E>) {}

	/** Whether the entity can be followed, whenever its state has changed. */
	is(available: boolean): void {
		this.available = available;
		if (available) this.follow();
		else this.leave();
	}

	/** Follow it, if it can be: also when Home Assistant can be reached again. */
	follow(): void {
		if (this.current || !this.available || !this.s.connected()) return;
		clearTimeout(this.retry);
		const current: Subscription = {};
		this.current = current;
		const isOld = () => this.current !== current;
		this.s
			.subscribe((event) => {
				if (!isOld()) this.s.hear(event);
			})
			.then(
				(stop) => {
					current.stop = stop;
					if (isOld()) unfollow(current);
					else this.refusals = 0;
				},
				(error: unknown) => {
					if (isOld()) return;
					this.current = undefined;
					if (++this.refusals === TOLD_AT) this.s.refused(errorText(error));
					this.retry = setTimeout(() => this.follow(), RETRY_MS);
				},
			);
	}

	/** Its entity or Home Assistant is away. */
	leave(): void {
		clearTimeout(this.retry);
		const { current } = this;
		this.current = undefined;
		if (current) unfollow(current);
	}
}

/** Home Assistant may have forgotten it already, or be gone. */
const unfollow = ({ stop }: Subscription) =>
	void Promise.resolve(stop?.()).catch(() => undefined);
