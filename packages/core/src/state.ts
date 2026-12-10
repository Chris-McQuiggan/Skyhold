/**
 * The core's single state tree (design 3.2 principle 2, 4.1).
 *
 * Only core services write to it. Clients (the UI over IPC, the MQTT bridge) subscribe to paths
 * and receive JSON values. The tree is persistent: an update copies the nodes along its path, so
 * a value handed to a subscriber is never mutated afterwards, and every value is deep-frozen.
 */

import { isJsonValue } from "./schema";
import { busy } from "./services/busy";
import type { StateValue } from "./state-paths";

export const STATE_ROOTS = [
	"display",
	"layout",
	"widgets",
	"plugins",
	"timers",
	"notifications",
	"media",
	"presence",
	"settings",
	"health",
] as const;

/** A dot-separated path whose first segment is a state root, for example "layout.current". */
export type StatePath = string;

export type StateListener = (value: unknown, path: StatePath) => void;

function splitPath(path: StatePath): string[] {
	if (path === "") return [];
	const parts = path.split(".");
	if (parts.some((p) => p === ""))
		throw new Error(`Invalid state path "${path}"`);
	if (!(STATE_ROOTS as readonly string[]).includes(parts[0]!))
		throw new Error(`Unknown state root in "${path}"`);
	return parts;
}

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const v of Object.values(value)) deepFreeze(v);
	}
	return value;
}

function getIn(node: unknown, parts: readonly string[]): unknown {
	let current = node;
	for (const part of parts) {
		if (current === null || typeof current !== "object") return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

function setIn(
	node: unknown,
	parts: readonly string[],
	value: unknown,
): unknown {
	if (parts.length === 0) return value;
	const [head, ...rest] = parts as [string, ...string[]];
	const base =
		node !== null && typeof node === "object" && !Array.isArray(node)
			? (node as Record<string, unknown>)
			: {};
	const next = { ...base };
	const child = setIn(base[head], rest, value);
	if (child === undefined) delete next[head];
	else next[head] = child;
	return Object.freeze(next);
}

/** True if one path is equal to, an ancestor of, or a descendant of the other. */
export function pathsOverlap(a: StatePath, b: StatePath): boolean {
	if (a === "" || b === "") return true;
	return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

export class StateTree {
	constructor(
		private readonly onListenerError: (
			error: unknown,
			path: StatePath,
		) => void = (error) => console.error("State listener failed", error),
	) {}

	private root: Record<string, unknown> = Object.freeze(
		Object.fromEntries(STATE_ROOTS.map((r) => [r, Object.freeze({})])),
	);
	private readonly listeners = new Map<StatePath, Set<StateListener>>();
	private batchDepth = 0;
	private pending: StatePath[] = [];

	/** The value at a path, typed by `StatePaths` where it lists the path. */
	get<P extends StatePath>(path: P): StateValue<P> {
		return getIn(this.root, splitPath(path)) as StateValue<P>;
	}

	/** Replace the value at a path. `undefined` removes the key. Values must be JSON. */
	set<P extends StatePath>(path: P, value: StateValue<P> | undefined): void {
		const parts = splitPath(path);
		if (parts.length === 0)
			throw new Error("Cannot replace the whole state tree");
		if (value !== undefined && !isJsonValue(value))
			throw new Error(`State at "${path}" must be a JSON value`);
		const frozen =
			value === undefined ? undefined : deepFreeze(structuredClone(value));
		if (parts.length === 1 && frozen === undefined)
			throw new Error(`Cannot remove state root "${path}"`);
		this.root = setIn(this.root, parts, frozen) as Record<string, unknown>;
		this.changed(path);
	}

	/** Apply a function to the current value at a path and store the result. */
	update<P extends StatePath>(
		path: P,
		fn: (current: StateValue<P> | undefined) => StateValue<P> | undefined,
	): void {
		this.set(path, fn(this.get(path)));
	}

	/** Group several writes so subscribers are notified once per affected path. */
	batch<R>(fn: () => R): R {
		this.batchDepth++;
		try {
			return fn();
		} finally {
			this.batchDepth--;
			if (this.batchDepth === 0) this.flush();
		}
	}

	/**
	 * Subscribe to a path. The listener receives the value at its own path whenever a change
	 * overlaps it, and is called once immediately with the current value.
	 */
	subscribe(
		path: StatePath,
		listener: StateListener,
		options: { immediate?: boolean } = {},
	): () => void {
		splitPath(path);
		let set = this.listeners.get(path);
		if (!set) this.listeners.set(path, (set = new Set()));
		set.add(listener);
		if (options.immediate ?? true) listener(this.get(path), path);
		return () => {
			set.delete(listener);
			if (set.size === 0) this.listeners.delete(path);
		};
	}

	private changed(path: StatePath): void {
		this.pending.push(path);
		if (this.batchDepth === 0) this.flush();
	}

	private flush(): void {
		const changed = this.pending;
		this.pending = [];
		if (changed.length === 0) return;
		for (const [path, set] of [...this.listeners]) {
			if (!changed.some((c) => pathsOverlap(c, path))) continue;
			const value = this.get(path);
			for (const listener of [...set]) {
				try {
					busy.time(
						() => `state ${String(path)}`,
						() => listener(value, path),
					);
				} catch (error) {
					// A failing subscriber must not break the core or other subscribers.
					this.onListenerError(error, path);
				}
			}
		}
	}
}
