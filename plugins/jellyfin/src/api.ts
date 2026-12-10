/**
 * Jellyfin's REST API (docs/plugins/jellyfin.md#api), about thirty endpoints, on the SDK's REST
 * client. Every request carries the `Authorization: MediaBrowser ...` header with the user's access
 * token (Jellyfin 12 disabled the legacy headers and query parameter). Nothing here logs the
 * token, a URL with a query string or a response body.
 */
import {
	parseVersion,
	type RestClient,
	type RestQuery,
	restClient,
	versionAtLeast,
} from "@skyhold/sdk";

export interface Identity {
	client: string;
	device: string;
	deviceId: string;
	version: string;
}

/** The `Authorization` header value; without a token for sign-in requests. */
export function authorization(id: Identity, token?: string): string {
	const q = (v: string) => `"${v.replace(/["\\\r\n]/g, "")}"`;
	return [
		`MediaBrowser Client=${q(id.client)}`,
		`Device=${q(id.device)}`,
		`DeviceId=${q(id.deviceId)}`,
		`Version=${q(id.version)}`,
		...(token ? [`Token=${q(token)}`] : []),
	].join(", ");
}

export interface JellyfinApi {
	readonly baseUrl: string;
	get<T>(path: string, query?: RestQuery): Promise<T>;
	/** A POST whose JSON answer is wanted. */
	post<T>(path: string, body?: unknown, query?: RestQuery): Promise<T>;
	/** A POST whose answer, usually empty, is not wanted, such as a playback report. */
	send(path: string, body?: unknown, query?: RestQuery): Promise<void>;
	del(path: string, query?: RestQuery): Promise<void>;
	/** An image's or text track's bytes, read within the time limit. */
	bytes(path: string, query?: RestQuery): Promise<Uint8Array>;
	/** A media response, streamed; `range` is an HTTP Range header value. */
	stream(path: string, query?: RestQuery, range?: string): Promise<Response>;
	/** The URL of the socket, with the token as `ApiKey` (Node's WebSocket cannot set headers). */
	socketUrl(): string;
	/** The same client with another time limit for JSON requests (streams keep theirs). */
	withTimeout(ms: number): JellyfinApi;
}

/**
 * A client for a user's access token, or for signing in when `token` is empty. `timeoutMs` is the
 * time limit for background work: connecting, Live TV and the guide.
 */
export function jellyfinApi(
	baseUrl: string,
	identity: Identity,
	token: string,
	fetchImpl?: typeof fetch,
	timeoutMs?: number,
): JellyfinApi {
	const rest = restClient({
		service: "Jellyfin",
		baseUrl,
		headers: { Authorization: authorization(identity, token) },
		messages: {
			401: "Jellyfin refused the token",
			503: "Jellyfin is starting",
		},
		...(timeoutMs ? { timeoutMs } : {}),
		...(fetchImpl ? { fetch: fetchImpl } : {}),
	});
	const socketUrl = () => {
		const u = new URL(`${rest.baseUrl}/socket`);
		u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
		u.searchParams.set("ApiKey", token);
		u.searchParams.set("deviceId", identity.deviceId);
		return u.toString();
	};
	return endpoints(rest, socketUrl);
}

function endpoints(rest: RestClient, socketUrl: () => string): JellyfinApi {
	return {
		baseUrl: rest.baseUrl,
		get: (path, query) => rest.json(path, { query }),
		post: (path, body, query) =>
			rest.json(path, { method: "POST", body: body ?? {}, query }),
		async send(path, body, query) {
			await rest.text(path, { method: "POST", body: body ?? {}, query });
		},
		async del(path, query) {
			await rest.text(path, { method: "DELETE", query });
		},
		bytes: async (path, query) => (await rest.bytes(path, { query })).bytes,
		stream: (path, query, range) => rest.stream(path, { query, range }),
		socketUrl,
		withTimeout: (ms) => endpoints(rest.withTimeout(ms), socketUrl),
	};
}

/** Jellyfin 12.4 or later (docs/plugins/jellyfin.md, Supported versions). */
export const MINIMUM_VERSION = [12, 4];

/** Whether the server's version string is one the plugin supports. */
export function supported(version: string | undefined): boolean {
	const v = parseVersion(version);
	return !!v && versionAtLeast(v, MINIMUM_VERSION);
}
