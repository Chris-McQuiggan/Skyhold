/**
 * The core event bus (design 3.1). Events are transient facts ("widget.opened"); state is in the
 * state tree. The MQTT bridge publishes selected events to `skyhold/<id>/event/<type>`.
 */

import { busy } from "./services/busy";

export interface CoreEvent<T = unknown> {
	type: string;
	at: number;
	data: T;
}

export type EventListener = (event: CoreEvent) => void;

export class EventBus {
	private readonly listeners = new Map<string, Set<EventListener>>();

	constructor(
		private readonly now: () => number = Date.now,
		private readonly onListenerError: (
			error: unknown,
			event: CoreEvent,
		) => void = (error) => console.error("Event listener failed", error),
	) {}

	emit<T>(type: string, data: T): CoreEvent<T> {
		const event: CoreEvent<T> = Object.freeze({ type, at: this.now(), data });
		for (const key of [type, "*"]) {
			for (const listener of [...(this.listeners.get(key) ?? [])]) {
				try {
					busy.time(
						() => `event ${type}`,
						() => listener(event),
					);
				} catch (error) {
					this.onListenerError(error, event);
				}
			}
		}
		return event;
	}

	/** Listen to one event type, or to every event with "*". Returns an unsubscribe function. */
	on(type: string, listener: EventListener): () => void {
		let set = this.listeners.get(type);
		if (!set) this.listeners.set(type, (set = new Set()));
		set.add(listener);
		return () => set.delete(listener);
	}
}
