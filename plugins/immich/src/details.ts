/**
 * One photo's details (`photos.get`), kept beside its cached slideshow image so the slideshow
 * carries on while Immich cannot be reached.
 */
import { PluginError, type MediaHandler } from "@skyhold/sdk";
import type { DiskCache } from "@skyhold/sdk/disk-cache";
import { optional, type Connection } from "./connection";
import { detail, type IAlbum, type IAsset, type IFace } from "./mapping";

type Detail = NonNullable<ReturnType<typeof detail>>;

const detailName = (id: string) => `${id}-detail`;

export function createDetails(
	conn: Connection,
	images: () => DiskCache | null,
	media: MediaHandler,
) {
	/** The kept details of a photo whose slideshow image is cached too, or null. */
	async function cachedDetail(id: string): Promise<Detail | null> {
		const cache = images();
		if (!cache || !(await cache.get(`${id}-screen`))) return null;
		const kept = await cache.get(detailName(id));
		if (!kept) return null;
		try {
			return JSON.parse(new TextDecoder().decode(kept)) as Detail;
		} catch {
			return null;
		}
	}

	async function get(id: string): Promise<Detail> {
		let a: IAsset;
		try {
			a = await conn.call("Reading a photo", (x) =>
				x.get<IAsset>(`/assets/${id}`),
			);
		} catch (error) {
			// Immich cannot be reached: a photo already shown comes from the cache. A photo Immich
			// says is gone is not.
			if (error instanceof PluginError && error.code === "unavailable") {
				const kept = await cachedDetail(id);
				if (kept) return kept;
			}
			throw error;
		}
		const api = conn.api!;
		const [faces, albums] = await Promise.all([
			optional(() => api.get<IFace[]>("/faces", { id })).catch(() => null),
			optional(() => api.get<IAlbum[]>("/albums", { assetId: id })).catch(
				() => null,
			),
		]);
		const result = detail(a, faces ?? [], albums ?? []);
		if (!result)
			throw new PluginError("not-found", "That photo cannot be shown");
		// Warm the cache with the slideshow image and keep the details, so it survives an outage.
		void media({ ref: `${id}:screen`, method: "GET" }).catch(() => {});
		const cache = images();
		if (cache && result.kind === "image")
			void cache
				.put(detailName(id), new TextEncoder().encode(JSON.stringify(result)))
				.catch(() => {});
		return result;
	}

	return { get };
}
