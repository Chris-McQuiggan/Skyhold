/**
 * The media path (ADR-019): images, cached on disk, and the streams and text tracks a playback
 * session points at, relayed from Jellyfin to the hub.
 */
import {
	PluginError,
	RestError,
	imageType,
	rangeHeader,
	relayResponse,
	type MediaHandler,
} from "@skyhold/sdk";
import type { DiskCache } from "@skyhold/sdk/disk-cache";
import type { Connection } from "./connection";
import { parseImageRef } from "./mapping";
import { contentType, type Playback } from "./playback";

/** Jellyfin serves JPEG, PNG or WebP images. */
const sniff = (bytes: Uint8Array) => imageType(bytes) ?? "image/webp";

export function createMediaHandler(
	conn: Connection,
	parts: () => { images: DiskCache | null; playback: Playback | null },
): MediaHandler {
	/** Null for media Jellyfin no longer has; any other failure goes to `fail`. */
	const gone =
		(what: string) =>
		(error: unknown): null => {
			if (error instanceof RestError && error.kind === "not-found") return null;
			return conn.fail(error, what);
		};

	return async ({ ref, method, range }) => {
		const api = conn.api;
		if (!api || conn.down) return null;
		const { images, playback } = parts();
		const img = parseImageRef(ref);
		if (img) {
			const name = `${img.itemId}-${img.type}-${img.width}-${img.tag}`;
			const cached = await images?.get(name);
			if (cached)
				return { contentType: sniff(cached), body: cached, maxAge: 86_400 };
			const bytes = await api
				.bytes(`/Items/${img.itemId}/Images/${img.type}`, {
					maxWidth: img.width,
					quality: 85,
					tag: img.tag,
				})
				.catch(gone("Reading an image"));
			if (!bytes) return null;
			await images?.put(name, bytes);
			return { contentType: sniff(bytes), body: bytes, maxAge: 86_400 };
		}
		const target = playback?.target(ref);
		if (!target) return null;
		if (target.text) {
			const bytes = await api
				.bytes(target.path, target.query)
				.catch(gone("Reading a text track"));
			return bytes && { contentType: "text/vtt", body: bytes, maxAge: 3600 };
		}
		const res = await api
			.stream(
				target.path,
				target.query,
				!target.unbounded && range ? rangeHeader(range) : undefined,
			)
			.catch(gone("Reading a stream"));
		if (!res) return null;
		const type = contentType(
			res.headers.get("content-type"),
			target.container,
			target.audio,
		);
		if (!type) {
			await res.body?.cancel().catch(() => {});
			throw new PluginError(
				"cannot-play",
				"Jellyfin sent a type the hub cannot play",
			);
		}
		return relayResponse(res, { method, range }, type, target.unbounded);
	};
}
