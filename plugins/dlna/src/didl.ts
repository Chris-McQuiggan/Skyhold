/**
 * DIDL-Lite metadata from `CurrentURIMetaData` (DLNA plugin document "Integration", Metadata):
 * title, artists, album, artwork, class and the resource's protocol info and duration. Missing
 * or unreadable metadata is not an error.
 */
import { child, childText, descendants, parseXml } from "./xml";
import { parseTime } from "./upnp";

export const MAX_DIDL_BYTES = 32 * 1024;

export interface DidlItem {
	title?: string;
	artists?: string[];
	album?: string;
	artworkUrl?: string;
	/** `audio`, `video` or `image` from `upnp:class`. */
	mediaClass?: "audio" | "video" | "image";
	contentType?: string;
	durationSec?: number;
}

export function parseDidl(text: string | undefined): DidlItem {
	if (!text || !text.trim()) return {};
	let root;
	try {
		root = parseXml(text, MAX_DIDL_BYTES);
	} catch {
		return {};
	}
	const item = child(root, "item") ?? child(root, "container") ?? root;
	const out: DidlItem = {};
	const title = childText(item, "title");
	if (title) out.title = title.slice(0, 200);
	const artists = [
		...descendants(item, "artist"),
		...descendants(item, "creator"),
	]
		.map((e) => e.text.trim())
		.filter(Boolean);
	if (artists.length) out.artists = [...new Set(artists)].slice(0, 8);
	const album = childText(item, "album");
	if (album) out.album = album.slice(0, 200);
	const art = childText(item, "albumArtURI");
	if (art && /^https?:\/\//i.test(art)) out.artworkUrl = art;
	const cls = childText(item, "class") ?? "";
	if (/audioItem/i.test(cls)) out.mediaClass = "audio";
	else if (/videoItem/i.test(cls)) out.mediaClass = "video";
	else if (/imageItem/i.test(cls)) out.mediaClass = "image";
	const res = child(item, "res");
	const proto = res?.attrs.protocolInfo?.split(":");
	if (proto?.[2]) out.contentType = proto[2].toLowerCase();
	const duration = res?.attrs.duration
		? parseTime(res.attrs.duration)
		: undefined;
	if (duration) out.durationSec = duration;
	return out;
}
