/**
 * Media path in the shell (ADR-019): requests for `skyhold://ui/_media/...` go to the core's
 * media service instead of the renderer build, and its answer becomes a streamed web Response.
 */
import {
	MEDIA_PATH_PREFIX,
	type MediaHttpRequest,
	type MediaHttpResponse,
} from "@skyhold/core";
import { UI_SCHEME } from "./security";

/** The media request in a `skyhold://ui/_media/...` URL, or null for any other URL. */
export function mediaRequestOf(request: {
	url: string;
	method: string;
	headers: { get(name: string): string | null };
}): MediaHttpRequest | null {
	let url: URL;
	try {
		url = new URL(request.url);
	} catch {
		return null;
	}
	if (url.protocol !== `${UI_SCHEME}:` || url.host !== "ui") return null;
	if (!url.pathname.startsWith(MEDIA_PATH_PREFIX)) return null;
	return {
		path: url.pathname,
		method: request.method,
		range: request.headers.get("range"),
	};
}

/** Stream the core's media response; cancelling the stream cancels the plugin's transfer. */
export function toWebResponse(res: MediaHttpResponse): Response {
	const source = res.body;
	if (!source)
		return new Response(null, { status: res.status, headers: res.headers });
	const iterator = source[Symbol.asyncIterator]();
	const stream = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const next = await iterator.next();
				if (next.done) controller.close();
				else controller.enqueue(next.value);
			} catch (error) {
				controller.error(error);
			}
		},
		cancel() {
			source.cancel();
		},
	});
	return new Response(stream, { status: res.status, headers: res.headers });
}
