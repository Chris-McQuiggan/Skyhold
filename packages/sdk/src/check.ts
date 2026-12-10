/**
 * Field checks shared by the capability validators. Plugin data is untrusted, so every validator
 * checks it field by field before the core accepts it. Checks whose limits differ between
 * capabilities, such as the longest id, stay with the capability.
 */
import { isMediaRef } from "./media-ref";

export type Obj = Record<string, unknown>;

/** Rewrites one id or media ref, as the `map…Ids` and `map…Refs` functions apply it. */
export type MapString = (s: string) => string;

export const isObj = (v: unknown): v is Obj =>
	!!v && typeof v === "object" && !Array.isArray(v);
export const isStr = (v: unknown): v is string => typeof v === "string";
export const isNum = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v);
export const optBool = (v: unknown) =>
	v === undefined || typeof v === "boolean";

/** Absent, or refs to the three image sizes (`small`, `screen`, `full`). */
export const optImageRefs = (v: unknown) =>
	v === undefined ||
	(isObj(v) &&
		isMediaRef(v.small) &&
		isMediaRef(v.screen) &&
		isMediaRef(v.full));

/** Absent, or a page size from 1 to `max`. */
export const optLimit = (v: unknown, max: number) =>
	v === undefined ||
	(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max);

/** An array of at most `max` items, each passing `check`; the first problem found, or null. */
export function checkEach(
	v: unknown,
	max: number,
	check: (item: unknown) => string | null,
): string | null {
	if (!Array.isArray(v) || v.length > max) return `at most ${max} items`;
	for (const item of v) {
		const problem = check(item);
		if (problem) return problem;
	}
	return null;
}
