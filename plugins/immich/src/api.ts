/**
 * Immich's REST API (docs/plugins/immich.md#api), about fifteen endpoints, on the SDK's REST
 * client. Every request sends the API key in the `x-api-key` header; nothing here logs the key or
 * response bodies.
 */
import {
	type RestQuery,
	restClient,
	trimTrailingSlashes,
	versionAtLeast,
} from "@skyhold/sdk";

export interface ImmichApi {
	get<T>(path: string, query?: RestQuery): Promise<T>;
	post<T>(path: string, body: unknown): Promise<T>;
	/** An image's bytes. */
	bytes(path: string, query?: RestQuery): Promise<Uint8Array>;
	/** A video once its headers arrive; `range` is an HTTP Range header value. */
	stream(path: string, range?: string): Promise<Response>;
}

export function immichApi(
	baseUrl: string,
	key: string,
	fetchImpl?: typeof fetch,
): ImmichApi {
	const rest = restClient({
		service: "Immich",
		baseUrl: `${trimTrailingSlashes(baseUrl)}/api`,
		headers: { "x-api-key": key },
		messages: {
			401: "Immich rejected the API key",
			403: "The API key lacks a permission",
		},
		...(fetchImpl ? { fetch: fetchImpl } : {}),
	});
	return {
		get: (path, query) => rest.json(path, { query }),
		post: (path, body) => rest.json(path, { method: "POST", body }),
		bytes: async (path, query) => (await rest.bytes(path, { query })).bytes,
		stream: (path, range) => rest.stream(path, { range }),
	};
}

/** Immich v3.4 or later (docs/plugins/immich.md, Supported versions). */
export const MINIMUM_VERSION = [3, 4];

/** Whether the server's version, as `/server/version` gives it, is one the plugin supports. */
export function supported(v: { major: number; minor: number }): boolean {
	return versionAtLeast([v.major, v.minor], MINIMUM_VERSION);
}
