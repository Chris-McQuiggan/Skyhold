/** Small helpers for pages: load an operation's result, run an action with feedback. */
import type {
	AdminOperationName,
	OpArgs,
	OpResult,
} from "@skyhold/shell/admin-contract";
import { ref, type Ref } from "vue";
import { ApiError, op, type OpArgsParam } from "./api";

/** An operation's result, loaded on demand; `args` gives its arguments at each load. */
export function useOp<N extends AdminOperationName>(
	name: N,
	args?: () => OpArgs<N>,
) {
	const data = ref<OpResult<N> | null>(null) as Ref<OpResult<N> | null>;
	const error = ref("");
	const loading = ref(false);
	const load = async () => {
		loading.value = true;
		try {
			data.value = await op(
				name,
				...((args ? [args()] : []) as OpArgsParam<N>),
			);
			error.value = "";
		} catch (e) {
			error.value = message(e);
		} finally {
			loading.value = false;
		}
	};
	return { data, error, loading, load };
}

export function message(e: unknown): string {
	if (e instanceof ApiError)
		return e.details?.problems?.length
			? `${e.message}: ${e.details.problems.join("; ")}`
			: e.message;
	return String((e as Error)?.message ?? e);
}

/** Run an action, keeping its outcome message for the page. */
export function useAction() {
	const busy = ref(false);
	const result = ref("");
	const error = ref("");
	const run = async <T>(fn: () => Promise<T>, done?: (r: T) => string) => {
		busy.value = true;
		error.value = "";
		result.value = "";
		try {
			const r = await fn();
			result.value = done ? done(r) : "";
			return r;
		} catch (e) {
			error.value = message(e);
			return undefined;
		} finally {
			busy.value = false;
		}
	};
	return { busy, result, error, run };
}

/**
 * A deep copy of JSON data. `structuredClone` cannot copy Vue's reactive proxies (it throws
 * DataCloneError), and everything the pages edit is JSON from the hub.
 */
export function copy<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}
