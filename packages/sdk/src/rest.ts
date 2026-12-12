/**
 * A small JSON REST client for plugins, so that none needs a client package or its own copy of
 * the plumbing: every request has a time limit, a failing status becomes an error kind, and each
 * message names the service. A plugin wraps it with its service's endpoints and credential
 * header. Nothing here logs a header, a URL with a query string or a body.
 */
import { checkedFetch, trimTrailingSlashes } from "./net";

export type RestErrorKind =
	/** 401: the credential was refused. */
	| "auth"
	/** 403: the credential lacks a permission. */
	| "forbidden"
	| "not-found"
	/** 502, 503 or 504: starting, or behind a proxy that cannot reach it. */
	| "unavailable"
	/** Any other failing status, or an answer that is not what was asked for. */
	| "http"
	/** No connection, or it broke. */
	| "network"
	/** Connected, but no answer in time: busy rather than unreachable. */
	| "timeout";

export class RestError extends Error {
	constructor(
		readonly kind: RestErrorKind,
		message: string,
		readonly status?: number,
	) {
		super(message);
		this.name = "RestError";
	}
}

/**
 * What a log line may say about a failure: a RestError's kind and status, else just `error`. The
 * message is left out, so a log never carries a server's own words.
 */
export function failureFields(error: unknown): {
	kind: string;
	status?: number;
} {
	if (!(error instanceof RestError)) return { kind: "error" };
	return error.status
		? { kind: error.kind, status: error.status }
		: { kind: error.kind };
}

export type RestQueryValue = string | number | boolean | undefined | string[];
export type RestQuery = Record<string, RestQueryValue>;

/** `base` and `path` with the query: undefined values are left out, arrays repeat their key. */
export function restUrl(base: string, path: string, query?: RestQuery): string {
	const u = new URL(`${base}${path}`);
	for (const [k, v] of Object.entries(query ?? {})) {
		if (v === undefined) continue;
		if (Array.isArray(v)) for (const x of v) u.searchParams.append(k, x);
		else u.searchParams.set(k, String(v));
	}
	return u.toString();
}

export interface RestRequest {
	method?: string;
	query?: RestQuery;
	/** Sent as JSON. */
	body?: unknown;
	accept?: string;
	/** An HTTP Range header value. */
	range?: string;
}

export interface RestOptions {
	/** The service's name, for messages: "Cannot reach Mealie". */
	service: string;
	/** The root every path is added to; a trailing slash is ignored. */
	baseUrl: string;
	/** Headers on every request, such as the credential. */
	headers: Record<string, string>;
	/** For a request and the reading of its body. Default 15 s. */
	timeoutMs?: number;
	/** For a stream's headers only: its body may last a whole film. Default 30 s. */
	streamTimeoutMs?: number;
	/** The service's own words for a status: `{ 401: "Mealie rejected the API token" }`. */
	messages?: Partial<Record<number, string>>;
	/** Kinds for statuses that the service uses unusually: `{ 403: "auth" }`. */
	kinds?: Partial<Record<number, RestErrorKind>>;
	/** Refuse a redirect instead of following it. */
	noRedirects?: boolean;
	fetch?: typeof fetch;
}

export interface RestBytes {
	bytes: Uint8Array;
	status: number;
	headers: Headers;
}

export interface RestClient {
	/** The root without a trailing slash. */
	readonly baseUrl: string;
	/** The answer's body as text, `""` when it has none, read within the time limit. */
	text(path: string, init?: RestRequest): Promise<string>;
	/** The answer's body as JSON; an empty body is an error. */
	json<T>(path: string, init?: RestRequest): Promise<T>;
	/** The answer's body as JSON, or undefined when it has none, as a command's answer may. */
	optionalJson<T>(path: string, init?: RestRequest): Promise<T | undefined>;
	/** The answer's bytes, with its status and headers, read within the time limit. */
	bytes(path: string, init?: RestRequest): Promise<RestBytes>;
	/** The answer once its headers arrive; the time limit does not cover its body. */
	stream(path: string, init?: RestRequest): Promise<Response>;
	/** The same client with another time limit for requests (streams keep theirs). */
	withTimeout(ms: number): RestClient;
}

export const REST_TIMEOUT_MS = 15_000;
export const REST_STREAM_TIMEOUT_MS = 30_000;

const STATUS_KINDS: Partial<Record<number, RestErrorKind>> = {
	401: "auth",
	403: "forbidden",
	404: "not-found",
	502: "unavailable",
	503: "unavailable",
	504: "unavailable",
};

export function restClient(o: RestOptions): RestClient {
	const base = trimTrailingSlashes(o.baseUrl);
	const timeoutMs = o.timeoutMs ?? REST_TIMEOUT_MS;
	const send = o.fetch ?? checkedFetch;
	const { service } = o;

	const statusError = (status: number): RestError => {
		const kind = o.kinds?.[status] ?? STATUS_KINDS[status] ?? "http";
		const words: Record<RestErrorKind, string> = {
			auth: `${service} refused the credential`,
			forbidden: `${service} refused that`,
			"not-found": `Not found in ${service}`,
			unavailable: `${service} is not available`,
			http: `${service} answered ${status}`,
			network: `Cannot reach ${service}`,
			timeout: `${service} did not answer in time`,
		};
		return new RestError(kind, o.messages?.[status] ?? words[kind], status);
	};

	/** A failed fetch or body read: a timeout when the time limit aborted it, else the network. */
	const failure = (error: unknown, signal: AbortSignal): RestError => {
		const reason = signal.reason as { name?: string } | undefined;
		if (signal.aborted && reason?.name === "TimeoutError")
			return new RestError("timeout", `${service} did not answer in time`);
		return new RestError(
			"network",
			`Cannot reach ${service} (${(error as Error | undefined)?.name ?? "error"})`,
		);
	};

	/** Send a request and `read` its answer, both within `ms`. Any failure is a RestError. */
	async function exchange<T>(
		path: string,
		init: RestRequest,
		ms: number,
		read: (res: Response) => T | Promise<T>,
	): Promise<T> {
		const controller = new AbortController();
		const timer = setTimeout(
			() => controller.abort(new DOMException("timeout", "TimeoutError")),
			ms,
		);
		(timer as { unref?: () => void }).unref?.();
		try {
			let res: Response;
			try {
				res = await send(restUrl(base, path, init.query), {
					method: init.method ?? "GET",
					headers: {
						...o.headers,
						Accept: init.accept ?? "application/json",
						...(init.body === undefined
							? {}
							: { "Content-Type": "application/json" }),
						...(init.range ? { Range: init.range } : {}),
					},
					...(init.body === undefined
						? {}
						: { body: JSON.stringify(init.body) }),
					signal: controller.signal,
					...(o.noRedirects ? { redirect: "error" as const } : {}),
				});
			} catch (error) {
				throw failure(error, controller.signal);
			}
			if (!res.ok) {
				await res.body?.cancel().catch(() => {});
				throw statusError(res.status);
			}
			try {
				return await read(res);
			} catch (error) {
				throw error instanceof RestError
					? error
					: failure(error, controller.signal);
			}
		} finally {
			clearTimeout(timer);
		}
	}

	const client: RestClient = {
		baseUrl: base,
		text: (path, init = {}) =>
			exchange(path, init, timeoutMs, (res) => res.text()),
		async json<T>(path: string, init: RestRequest = {}) {
			const value = await client.optionalJson<T>(path, init);
			if (value === undefined)
				throw new RestError("http", `${service} sent no data`);
			return value;
		},
		async optionalJson<T>(path: string, init: RestRequest = {}) {
			const text = await client.text(path, init);
			if (!text) return undefined;
			try {
				return JSON.parse(text) as T;
			} catch {
				throw new RestError(
					"http",
					`${service} sent an answer that is not JSON`,
				);
			}
		},
		bytes: (path, init = {}) =>
			exchange(path, { accept: "*/*", ...init }, timeoutMs, async (res) => ({
				bytes: new Uint8Array(await res.arrayBuffer()),
				status: res.status,
				headers: res.headers,
			})),
		stream: (path, init = {}) =>
			exchange(
				path,
				{ accept: "*/*", ...init },
				o.streamTimeoutMs ?? REST_STREAM_TIMEOUT_MS,
				(res) => res,
			),
		withTimeout: (ms) => restClient({ ...o, timeoutMs: ms }),
	};
	return client;
}
