/**
 * GET with a timeout and a size limit. Errors carry a kind and a status only: TfL's key is in the
 * query string, so URLs and bodies never reach a message or a log.
 */
export type FailureKind = "auth" | "rate-limit" | "not-found" | "unavailable";

export class RequestError extends Error {
	constructor(
		readonly kind: FailureKind,
		readonly status?: number,
		readonly retryAfterMs?: number,
	) {
		super(`Request failed (${kind}${status ? `, HTTP ${status}` : ""})`);
		this.name = "RequestError";
	}
}

export const JSON_LIMIT = 2 * 1024 * 1024;
export const XML_LIMIT = 8 * 1024 * 1024;
/** The Knowledgebase Stations feed lists every station in full; fetched for lookups only. */
export const STATIONS_LIMIT = 64 * 1024 * 1024;
const TIMEOUT_MS = 10_000;

/** At most `limit` bytes of a body, or a failure. */
async function body(r: Response, limit: number): Promise<string> {
	if (!r.body) return "";
	const reader = r.body.getReader();
	const parts: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel().catch(() => {});
			throw new RequestError("unavailable", r.status);
		}
		parts.push(value);
	}
	return new TextDecoder().decode(Buffer.concat(parts));
}

export async function getText(
	url: string,
	headers: Record<string, string>,
	options: { fetch: typeof fetch; limit: number; timeoutMs?: number },
): Promise<string> {
	let r: Response;
	try {
		r = await options.fetch(url, {
			headers,
			// A key must not follow a redirect to another host.
			redirect: "manual",
			signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
		});
		if (r.ok) return await body(r, options.limit);
	} catch (error) {
		if (error instanceof RequestError) throw error;
		throw new RequestError("unavailable");
	}
	if (r.status === 429) {
		const said = await body(r, 4096).catch(() => "");
		// TfL answers a wrong key with 429 and these words, not 401 (observed).
		if (/invalid app_key/i.test(said)) throw new RequestError("auth", 429);
		const wait = Number(r.headers.get("retry-after"));
		throw new RequestError(
			"rate-limit",
			429,
			Number.isFinite(wait) && wait > 0 ? wait * 1000 : undefined,
		);
	}
	await r.body?.cancel().catch(() => {});
	if (r.status === 401 || r.status === 403)
		throw new RequestError("auth", r.status);
	if (r.status === 404 || r.status === 400)
		throw new RequestError("not-found", r.status);
	throw new RequestError("unavailable", r.status);
}

/** Whether a GET is accepted, without reading its body: for testing a large feed. */
export async function check(
	url: string,
	headers: Record<string, string>,
	options: { fetch: typeof fetch },
): Promise<void> {
	let r: Response;
	try {
		r = await options.fetch(url, {
			headers,
			redirect: "manual",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch {
		throw new RequestError("unavailable");
	}
	await r.body?.cancel().catch(() => {});
	if (r.ok) return;
	if (r.status === 401 || r.status === 403)
		throw new RequestError("auth", r.status);
	if (r.status === 404 || r.status === 400)
		throw new RequestError("not-found", r.status);
	if (r.status === 429) throw new RequestError("rate-limit", 429);
	throw new RequestError("unavailable", r.status);
}

export async function getJson(
	url: string,
	headers: Record<string, string>,
	options: { fetch: typeof fetch },
): Promise<unknown> {
	const text = await getText(url, headers, { ...options, limit: JSON_LIMIT });
	try {
		return JSON.parse(text);
	} catch {
		throw new RequestError("unavailable");
	}
}
