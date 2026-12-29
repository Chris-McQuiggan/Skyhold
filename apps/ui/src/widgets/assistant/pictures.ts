/**
 * An assistant's pictures, loaded before they are needed (ADR-047): the panel shows the next one
 * only once it can be drawn, so that a change of expression never shows half a picture.
 */

/** Enough for the characters who answered last, each with every expression. */
const KEPT = 64;
/** The most recent last. */
const kept = new Map<string, HTMLImageElement>();

/** It has been loaded, so it is drawn at once. */
export function isLoaded(url: string): boolean {
	const image = kept.get(url);
	return !!image && image.complete && image.naturalWidth > 0;
}

/** Load a picture, if it is not here already; whether it can be shown. */
export async function loadPicture(url: string): Promise<boolean> {
	const image = kept.get(url) ?? new Image();
	image.src ||= url;
	kept.delete(url);
	kept.set(url, image);
	if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
	if (isLoaded(url)) return true;
	try {
		await image.decode?.();
		return true;
	} catch {
		// Tried again the next time that it is wanted.
		if (kept.get(url) === image) kept.delete(url);
		return false;
	}
}
