/** The media path (ADR-019): recipe images, cached on disk. */
import { imageType, type MediaHandler } from "@skyhold/sdk";
import type { DiskCache } from "@skyhold/sdk/disk-cache";
import type { Connection } from "./connection";
import { IMAGE_FILES, parseImageRef } from "./mapping";

export function createMediaHandler(
	conn: Connection,
	images: () => DiskCache | null,
): MediaHandler {
	return async ({ ref }) => {
		const parsed = parseImageRef(ref);
		const api = conn.api;
		if (!parsed || !api) return null;
		const cache = images();
		const name = `${parsed.recipeId}-${parsed.size}.webp`;
		const cached = await cache?.get(name);
		if (cached)
			return { contentType: imageType(cached) ?? "image/webp", body: cached };
		try {
			const bytes = await api.bytes(
				`/api/media/recipes/${parsed.recipeId}/images/${IMAGE_FILES[parsed.size]}`,
			);
			await cache?.put(name, bytes);
			return { contentType: imageType(bytes) ?? "image/webp", body: bytes };
		} catch {
			return null;
		}
	};
}
