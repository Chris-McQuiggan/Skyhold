/**
 * The media path (ADR-019): covers, cached on disk, and the audio a listening session points at,
 * relayed from Audiobookshelf to the hub.
 */
import {
	RestError,
	imageType,
	rangeHeader,
	relayResponse,
	type MediaHandler,
} from "@skyhold/sdk";
import type { DiskCache } from "@skyhold/sdk/disk-cache";
import type { Connection } from "./connection";
import { parseCoverRef, SIZES } from "./mapping";

export function createMediaHandler(
	conn: Connection,
	covers: () => DiskCache | null,
): MediaHandler {
	/** Null for media the server no longer has; any other failure goes to `fail`. */
	const gone =
		(what: string) =>
		(error: unknown): null => {
			if (error instanceof RestError && error.kind === "not-found") return null;
			return conn.fail(error, what);
		};

	return async ({ ref, method, range }) => {
		const api = conn.api;
		if (!api || conn.down) return null;
		const cover = parseCoverRef(ref);
		if (cover) {
			const cache = covers();
			const name = `${cover.itemId}-${cover.size}`;
			const cached = await cache?.get(name);
			const cachedType = cached ? imageType(cached) : null;
			if (cached && cachedType)
				return { contentType: cachedType, body: cached, maxAge: 86_400 };
			const bytes = await api
				.bytes(`/api/items/${encodeURIComponent(cover.itemId)}/cover`, {
					width: SIZES[cover.size],
					format: "jpeg",
				})
				.catch(gone("Reading a cover"));
			if (!bytes) return null;
			// JPEG as asked for, or the original (PNG, WebP) when the server sends that instead.
			const type = imageType(bytes);
			if (!type) return null;
			await cache?.put(name, bytes);
			return { contentType: type, body: bytes, maxAge: 86_400 };
		}
		const track = conn.sessions?.target(ref);
		if (!track) return null;
		const res = await api
			.stream(track.path, undefined, range && rangeHeader(range))
			.catch(gone("Reading audio"));
		if (!res) return null;
		return relayResponse(res, { method, range }, track.contentType);
	};
}
