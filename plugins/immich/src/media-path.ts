/**
 * The media path (ADR-019): thumbnails, slideshow images and full-size photos, cached on disk,
 * and video streamed from Immich to the hub.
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
import { parseRef, THUMBNAIL_SIZE } from "./mapping";

/** Thumbnails are JPEG or WebP depending on the server's settings. */
const sniff = (bytes: Uint8Array) => imageType(bytes) ?? "image/webp";

const size = (k: "small" | "screen" | "full") => ({ size: THUMBNAIL_SIZE[k] });

export function createMediaHandler(
	conn: Connection,
	images: () => DiskCache | null,
): MediaHandler {
	/** The key may not read originals, which Immich sends for some full-size photos. */
	let fullRefused = false;

	return async ({ ref, method, range }) => {
		const parsed = parseRef(ref);
		const api = conn.api;
		if (!parsed || !api) return null;
		const { id, kind } = parsed;
		if (kind === "video") {
			// Streamed, so a long video is neither held in memory nor cut off by the time limit.
			const res = await api
				.stream(`/assets/${id}/video/playback`, range && rangeHeader(range))
				.catch((e) => conn.fail(e, "Reading a video"));
			const type = res.headers.get("content-type")?.split(";")[0]?.trim();
			return relayResponse(
				res,
				{ method, range },
				type === "video/webm" ? "video/webm" : "video/mp4",
			);
		}
		const cache = images();
		const name = `${id}-${kind}`;
		const cached = await cache?.get(name);
		if (cached)
			return {
				contentType: sniff(cached),
				body: cached,
				maxAge: 86_400,
			};
		const path =
			kind === "face" ? `/people/${id}/thumbnail` : `/assets/${id}/thumbnail`;
		// Immich sends a web-ready photo's full size as its original, which needs
		// `asset.download`; without it the preview stands in (docs/plugins/immich.md).
		const full = kind === "full" && !fullRefused;
		const query =
			kind === "face"
				? undefined
				: size(kind === "full" && fullRefused ? "screen" : kind);
		let bytes: Uint8Array;
		try {
			try {
				bytes = await api.bytes(path, query);
			} catch (error) {
				if (!(full && error instanceof RestError && error.kind === "forbidden"))
					throw error;
				if (!fullRefused)
					conn.ctx?.log(
						"info",
						"Full-size photos need asset.download; showing previews",
					);
				fullRefused = true;
				bytes = await api.bytes(path, size("screen"));
			}
		} catch (error) {
			if (error instanceof RestError && error.kind === "not-found") return null;
			return conn.fail(error, "Reading an image");
		}
		await cache?.put(name, bytes);
		return { contentType: sniff(bytes), body: bytes, maxAge: 86_400 };
	};
}
