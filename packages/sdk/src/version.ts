/** Server versions, for a plugin's check of the versions it supports. */

/** The numbers a version starts with: `v2.37.1-beta` → [2, 37, 1]; null when it has none. */
export function parseVersion(v: unknown): number[] | null {
	const m = /^v?(\d+(?:\.\d+)*)/.exec(typeof v === "string" ? v.trim() : "");
	return m ? m[1]!.split(".").map(Number) : null;
}

/** Whether `version` is `minimum` or later; a part that either leaves out counts as 0. */
export function versionAtLeast(
	version: readonly number[],
	minimum: readonly number[],
): boolean {
	for (let i = 0; i < Math.max(version.length, minimum.length); i++) {
		const a = version[i] ?? 0;
		const b = minimum[i] ?? 0;
		if (a !== b) return a > b;
	}
	return true;
}
