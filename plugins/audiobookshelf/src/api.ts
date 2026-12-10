/**
 * Audiobookshelf's REST API (docs/plugins/audiobookshelf.md#api) on the SDK's REST client. Every
 * request carries `Authorization: Bearer <API key>`. Nothing here logs the key, a URL with a query
 * string or a response body.
 */
import {
	parseVersion,
	type RestClient,
	type RestQuery,
	restClient,
	versionAtLeast,
} from "@skyhold/sdk";

export interface AbsApi {
	readonly baseUrl: string;
	get<T>(path: string, query?: RestQuery): Promise<T>;
	/** The answer's JSON, or undefined for an empty or plain answer such as `OK`. */
	post<T>(path: string, body?: unknown): Promise<T | undefined>;
	patch(path: string, body: unknown): Promise<void>;
	/** A cover's bytes, read within the time limit. */
	bytes(path: string, query?: RestQuery): Promise<Uint8Array>;
	/** An audio file, streamed; `range` is an HTTP Range header value. */
	stream(path: string, query?: RestQuery, range?: string): Promise<Response>;
	withTimeout(ms: number): AbsApi;
}

export function absApi(
	baseUrl: string,
	key: string,
	fetchImpl?: typeof fetch,
): AbsApi {
	return endpoints(
		restClient({
			service: "Audiobookshelf",
			baseUrl,
			headers: { Authorization: `Bearer ${key}` },
			messages: { 401: "Audiobookshelf refused the key" },
			noRedirects: true,
			...(fetchImpl ? { fetch: fetchImpl } : {}),
		}),
	);
}

function endpoints(rest: RestClient): AbsApi {
	return {
		baseUrl: rest.baseUrl,
		get: (path, query) => rest.json(path, { query }),
		async post<T>(path: string, body?: unknown) {
			const text = await rest.text(path, { method: "POST", body: body ?? {} });
			try {
				return text ? (JSON.parse(text) as T) : undefined;
			} catch {
				return undefined;
			}
		},
		async patch(path, body) {
			await rest.text(path, { method: "PATCH", body });
		},
		bytes: async (path, query) => (await rest.bytes(path, { query })).bytes,
		stream: (path, query, range) => rest.stream(path, { query, range }),
		withTimeout: (ms) => endpoints(rest.withTimeout(ms)),
	};
}

/** Audiobookshelf 2.37.1 or later (docs/plugins/audiobookshelf.md, Supported versions). */
export const MINIMUM_VERSION = [2, 37, 1];

/** Whether the server's version string is one the plugin supports. */
export function supported(version: unknown): boolean {
	const v = parseVersion(version);
	return !!v && versionAtLeast(v, MINIMUM_VERSION);
}

/**
 * When an API key expires, from its JWT `exp` claim (epoch ms), or null for a key without one.
 * Only the payload is read; the key is not checked here (the server does that).
 */
export function keyExpiry(key: string): number | null {
	const part = key.split(".")[1];
	if (!part) return null;
	try {
		const json = JSON.parse(
			Buffer.from(
				part.replace(/-/g, "+").replace(/_/g, "/"),
				"base64",
			).toString("utf8"),
		) as { exp?: unknown };
		return typeof json.exp === "number" && Number.isFinite(json.exp)
			? json.exp * 1000
			: null;
	} catch {
		return null;
	}
}

/** A library filter value: `<group>.<base64 value>`, as Audiobookshelf's own client sends. */
export function filter(group: string, value: string): string {
	// The query string encodes it once; the server decodes it and reads the base64.
	return `${group}.${Buffer.from(value, "utf8").toString("base64")}`;
}
