/**
 * Composables over the bridge client. The UI reads state by subscribing to paths and acts only
 * by invoking commands; it never mutates core state.
 */

import type { BridgeClient, CommandResult } from "@skyhold/core";
import { askForPin } from "../overlay/pinGate";
import {
	inject,
	onScopeDispose,
	shallowRef,
	type InjectionKey,
	type ShallowRef,
} from "vue";

export const CLIENT: InjectionKey<BridgeClient> = Symbol("skyhold-client");

export function useClient(): BridgeClient {
	const client = inject(CLIENT);
	if (!client) throw new Error("No Skyhold client provided");
	return client;
}

/** A read-only reactive view of one state path. */
export function useCoreState<T>(
	path: string,
	fallback: T,
): Readonly<ShallowRef<T>> {
	const client = useClient();
	const value = shallowRef<T>(fallback);
	const off = client.subscribe(path, (v) => {
		value.value = (v ?? fallback) as T;
	});
	onScopeDispose(off);
	return value;
}

/**
 * Invoke a command. A command the settings PIN protects asks for the PIN on the device, unlocks
 * and runs once more (design 8); cancelling leaves the `pin-required` result.
 */
/** Ask for the settings PIN and unlock with it; resolves true when unlocked. */
export function unlockWithPin(client: BridgeClient): Promise<boolean> {
	return askForPin(async (pin) => {
		const r = await client.invoke("pin.unlock", { pin });
		return r.status === "ok"
			? null
			: r.status === "failed" &&
				  (r.code === "wrong-pin" || r.code === "locked-out")
				? r.code
				: "failed";
	});
}

export function useInvoke() {
	const client = useClient();
	const run = async <R = unknown>(
		commandId: string,
		args?: unknown,
	): Promise<CommandResult<R>> => {
		let result = await client.invoke<R>(commandId, args);
		if (result.status === "failed" && result.code === "pin-required") {
			if (await unlockWithPin(client))
				result = await client.invoke<R>(commandId, args);
		}
		if (result.status === "rejected" || result.status === "failed")
			console.warn(`Command ${commandId} ${result.status}`, result);
		return result;
	};
	return run;
}
