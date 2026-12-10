/**
 * Helpers for Test connection (ADR-031): one read-only HTTP request with a timeout, and a mapping
 * from what went wrong to a `ProbeCode` the admin GUI explains. Messages never include the URL's
 * credentials, headers or response bodies.
 */
import { checkedFetch } from "./net";
import type { ProbeCode, ProbeResult } from "./protocol";

export const PROBE_TIMEOUT_MS = 10_000;

const CERT_CODES =
	/^(CERT_|UNABLE_TO_(GET|VERIFY)|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|ERR_TLS_CERT_ALTNAME_INVALID|ERR_SSL_)/;
const NET_CODES = new Set([
	"ECONNREFUSED",
	"ECONNRESET",
	"ENOTFOUND",
	"EAI_AGAIN",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"EPIPE",
	"UND_ERR_SOCKET",
	"UND_ERR_CONNECT_TIMEOUT",
]);

/** The error code inside a fetch failure (`TypeError: fetch failed` with a `cause`). */
function causeCode(error: unknown): string | undefined {
	let e = error as { code?: unknown; cause?: unknown } | undefined;
	for (let i = 0; e && i < 4; i++) {
		if (typeof e.code === "string") return e.code;
		e = e.cause as typeof e;
	}
	return undefined;
}

export function classifyProbeError(error: unknown): ProbeResult {
	const name = (error as Error)?.name;
	if (name === "AbortError" || name === "TimeoutError")
		return {
			ok: false,
			code: "timeout",
			message: "The service did not answer in time",
		};
	const code = causeCode(error);
	if (code && CERT_CODES.test(code))
		return {
			ok: false,
			code: "certificate",
			message: `The service's certificate is not trusted (${code})`,
		};
	if (code && NET_CODES.has(code))
		return {
			ok: false,
			code: "unreachable",
			message: `The service could not be reached (${code})`,
		};
	return {
		ok: false,
		code: "unreachable",
		message: "The service could not be reached",
	};
}

export function statusResult(status: number): ProbeResult {
	if (status >= 200 && status < 300) return { ok: true };
	if (status === 401 || status === 403)
		return {
			ok: false,
			code: "auth",
			message: `The service refused the credentials (HTTP ${status})`,
		};
	if (status === 404)
		return {
			ok: false,
			code: "invalid",
			message: "Nothing answered at that address (HTTP 404); check the URL",
		};
	return {
		ok: false,
		code: "error",
		message: `The service answered HTTP ${status}`,
	};
}

/** One GET with a timeout; the result says whether it succeeded and why not. */
export async function probeHttp(
	url: string,
	headers: Record<string, string>,
	options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<ProbeResult> {
	let parsed: URL;
	try {
		parsed = new URL(url);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
			throw new Error();
	} catch {
		return {
			ok: false,
			code: "invalid",
			message: "The URL is not an http or https address",
		};
	}
	try {
		const r = await (options.fetch ?? checkedFetch)(parsed, {
			headers,
			redirect: "manual",
			signal: AbortSignal.timeout(options.timeoutMs ?? PROBE_TIMEOUT_MS),
		});
		await r.body?.cancel().catch(() => {});
		return statusResult(r.status);
	} catch (error) {
		return classifyProbeError(error);
	}
}

/** A probe result for settings a plugin cannot use. */
export const invalidSettings = (message: string): ProbeResult => ({
	ok: false,
	code: "invalid" satisfies ProbeCode,
	message: message.slice(0, 200),
});
