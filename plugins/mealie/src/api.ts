/**
 * Mealie's REST API (docs/plugins/mealie.md#api), about twenty endpoints, on the SDK's REST
 * client. Every request sends the API token as a bearer token; nothing here logs the token or
 * response bodies.
 */
import {
	parseVersion,
	type RestQuery,
	restClient,
	versionAtLeast,
} from "@skyhold/sdk";

export interface MealieApi {
	get<T>(path: string, query?: RestQuery): Promise<T>;
	send<T>(
		method: "POST" | "PUT" | "DELETE",
		path: string,
		body?: unknown,
	): Promise<T>;
	/** An image's bytes. */
	bytes(path: string): Promise<Uint8Array>;
}

export function mealieApi(
	baseUrl: string,
	token: string,
	fetchImpl?: typeof fetch,
): MealieApi {
	const rest = restClient({
		service: "Mealie",
		baseUrl,
		headers: { Authorization: `Bearer ${token}` },
		// Mealie answers 403 for a token it does not accept, as well as 401.
		kinds: { 403: "auth" },
		messages: {
			401: "Mealie rejected the API token",
			403: "Mealie rejected the API token",
		},
		...(fetchImpl ? { fetch: fetchImpl } : {}),
	});
	return {
		get: (path, query) => rest.json(path, { query }),
		async send<T>(
			method: "POST" | "PUT" | "DELETE",
			path: string,
			body?: unknown,
		) {
			return ((await rest.optionalJson<T>(path, {
				method,
				...(body === undefined ? {} : { body }),
			})) ?? null) as T;
		},
		bytes: async (path) => (await rest.bytes(path)).bytes,
	};
}

/** Mealie 3.31.0 or later (docs/plugins/mealie.md, Supported versions). */
export const MINIMUM_VERSION = [3, 31, 0];

/** Whether the server's version is supported; a development build (`nightly`) may be. */
export function supportedVersion(v: string): "yes" | "no" | "development" {
	const parsed = parseVersion(v);
	if (!parsed) return /nightly|dev|beta/i.test(v) ? "development" : "no";
	return versionAtLeast(parsed, MINIMUM_VERSION) ? "yes" : "no";
}
