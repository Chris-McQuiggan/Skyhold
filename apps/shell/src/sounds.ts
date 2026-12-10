/**
 * The user sounds folder (design 4.5): MP3 files in `<app data>/sounds`. The shell lists them for
 * the core, follows changes, and serves them to the renderer at `skyhold://ui/_sounds/<file>`.
 * Only files in the current listing are served, by name, from that folder.
 */
import { mkdirSync, readdirSync, watch } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SOUND_FILE } from "@skyhold/core";
import { UI_SCHEME } from "./security";

export const SOUNDS_PATH_PREFIX = "/_sounds/";

export function listSounds(dir: string): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((e) => e.isFile() && SOUND_FILE.test(e.name))
			.map((e) => e.name);
	} catch {
		return [];
	}
}

/** Keep the core's list current; returns a function that stops watching. */
export function watchSounds(
	dir: string,
	update: (names: string[]) => void,
): () => void {
	try {
		mkdirSync(dir, { recursive: true });
	} catch {
		// listed as empty
	}
	update(listSounds(dir));
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const watcher = watch(dir, () => {
			clearTimeout(timer);
			timer = setTimeout(() => update(listSounds(dir)), 500);
		});
		return () => watcher.close();
	} catch {
		return () => {};
	}
}

/** The file URL for a `skyhold://ui/_sounds/<file>` request, or null for anything else. */
export function soundFileOf(
	url: string,
	dir: string,
	known: (name: string) => boolean,
): string | null {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return null;
	}
	if (u.protocol !== `${UI_SCHEME}:` || u.host !== "ui") return null;
	if (!u.pathname.startsWith(SOUNDS_PATH_PREFIX)) return null;
	let name: string;
	try {
		name = decodeURIComponent(u.pathname.slice(SOUNDS_PATH_PREFIX.length));
	} catch {
		return null;
	}
	if (!SOUND_FILE.test(name) || !known(name)) return null;
	return pathToFileURL(join(dir, name)).href;
}
