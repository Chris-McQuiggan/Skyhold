/** JSON read from a file or an upload is untrusted: its fields stay `unknown` until checked. */

/** Whether a parsed value is a JSON object (not an array), whose fields can then be checked. */
export const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
