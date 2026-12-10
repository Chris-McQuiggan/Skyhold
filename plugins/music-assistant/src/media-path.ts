/** The media path (ADR-019): artwork through Music Assistant's image proxy, cached on disk. */
import { checkedFetch, type MediaHandler } from "@skyhold/sdk";
import type { DiskCache } from "@skyhold/sdk/disk-cache";
import type { Connection } from "./connection";
import { parseArtRef } from "./mapping";

export function createMediaHandler(
	conn: Connection,
	art: () => DiskCache | null,
): MediaHandler {
	return async ({ ref }) => {
		const parsed = parseArtRef(ref);
		const { settings } = conn;
		if (!parsed || !settings) return null;
		const cache = art();
		const name = `${ref.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 180)}.jpg`;
		const cached = await cache?.get(name);
		if (cached)
			return {
				contentType: "image/jpeg",
				body: cached,
				maxAge: 86_400,
			};
		const res = await (conn.deps.fetch ?? checkedFetch)(
			`${settings.url}/imageproxy/${encodeURIComponent(parsed.proxyId)}?size=${parsed.size}&fmt=jpeg`,
			{
				headers: { Authorization: `Bearer ${conn.token}` },
				signal: AbortSignal.timeout(15_000),
			},
		).catch(() => null);
		if (!res?.ok) return null;
		const bytes = new Uint8Array(await res.arrayBuffer());
		await cache?.put(name, bytes);
		return {
			contentType: "image/jpeg",
			body: bytes,
			maxAge: 86_400,
		};
	};
}
