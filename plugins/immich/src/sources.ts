/**
 * The `photos` state: what this Immich server and key offer (features) and the sources to choose
 * from, refreshed on the instance's interval. The map's markers come with it.
 */
import type { PhotoSource, PhotosFeatures } from "@skyhold/sdk";
import { optional, type Connection } from "./connection";
import {
	albumSource,
	folderSources,
	localDate,
	personSource,
	tagSource,
	type IAlbum,
	type IMarker,
	type IPerson,
	type ITag,
} from "./mapping";

export class Sources {
	features: PhotosFeatures = {
		people: false,
		tags: false,
		folders: false,
		places: false,
		markers: false,
		textSearch: false,
		memories: false,
		video: true,
	};
	private markers: IMarker[] | null = null;

	constructor(private readonly conn: Connection) {}

	async refresh(): Promise<void> {
		const { api, ctx, settings } = this.conn;
		if (!api || !ctx || this.conn.down) return;
		const a = api;
		const server = await a.get<{
			facialRecognition?: boolean;
			map?: boolean;
			reverseGeocoding?: boolean;
			smartSearch?: boolean;
		}>("/server/features");
		const [albums, people, tags, folders, memories, found] = await Promise.all([
			optional(() => a.get<IAlbum[]>("/albums")),
			server.facialRecognition !== false
				? optional(() =>
						a.get<{ people: IPerson[] }>("/people", {
							withHidden: false,
							size: 1000,
						}),
					)
				: null,
			optional(() => a.get<ITag[]>("/tags")),
			optional(() => a.get<string[]>("/view/folder/unique-paths")),
			optional(() =>
				a.get<unknown[]>("/memories", { for: localDate(this.conn.now()) }),
			),
			server.map !== false
				? optional(() =>
						a.get<IMarker[]>("/map/markers", {
							withPartners: settings!.withPartners,
							withSharedAlbums: settings!.sharedAlbums,
						}),
					)
				: null,
		]);
		this.markers = found;
		const features: PhotosFeatures = {
			people: !!people,
			tags: !!tags,
			folders: !!folders,
			places: !!found && server.reverseGeocoding !== false,
			markers: !!found,
			textSearch: server.smartSearch === true,
			memories: !!memories,
			video: true,
		};
		this.features = features;
		const sources: PhotoSource[] = [
			{ id: "favourites", kind: "favourites" as const, name: "Favourites" },
			...(memories
				? [{ id: "memories", kind: "memories" as const, name: "On this day" }]
				: []),
			...(albums ?? []).map(albumSource),
			...(people?.people ?? [])
				.map(personSource)
				.filter((s): s is PhotoSource => s !== null),
			...(tags ?? []).map(tagSource),
			...folderSources(folders ?? []),
		].slice(0, 5000);
		ctx.publish("photos", {
			version: 1,
			features,
			sources,
			updatedAt: new Date(this.conn.now()).toISOString(),
		});
		if (!this.conn.down) ctx.health("ok");
	}

	/** Every marker on the map, as last refreshed, or read now. */
	async allMarkers(): Promise<IMarker[]> {
		if (this.markers) return this.markers;
		this.markers = await this.conn.call("Reading places", (a) =>
			a.get<IMarker[]>("/map/markers"),
		);
		return this.markers;
	}
}
