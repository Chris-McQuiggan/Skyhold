/**
 * Alarm sounds (design 4.5). Skyhold ships one default tone (synthesised in the renderer);
 * users add MP3 files to a `sounds` folder in the app data directory. The shell lists that folder
 * and serves its files to the renderer at `/_sounds/<file>`; the core publishes the list at
 * `settings.sounds` so Settings can offer them. A file that fails to decode is marked unavailable
 * by the renderer, and a missing chosen sound falls back to the default.
 */
import type { StateTree } from "../state";

export interface SoundFile {
	/** The file name, which is also its id. */
	id: string;
	/** For display: the file name without its extension. */
	name: string;
}

/**
 * The tones Skyhold ships, by id; the renderer synthesises them (`apps/ui/src/overlay/tones.ts`).
 * Their ids never end in `.mp3`, so they cannot clash with a file in the sounds folder.
 */
export const ALARM_TONES = [
	"default",
	"chime",
	"marimba",
	"kitchen",
	"cuckoo",
	"fanfare",
] as const;

export const SOUND_FILE = /^[^/\\\0]{1,200}\.mp3$/i;

export class SoundsService {
	private files: SoundFile[] = [];

	constructor(private readonly state: StateTree) {
		this.publish();
	}

	/** The shell's listing of the sounds folder. Anything but plain MP3 file names is ignored. */
	setFiles(names: string[]): void {
		this.files = names
			.filter((n) => SOUND_FILE.test(n))
			.sort((a, b) => a.localeCompare(b))
			.slice(0, 200)
			.map((id) => ({ id, name: id.replace(/\.mp3$/i, "") }));
		this.publish();
	}

	has(id: string): boolean {
		return this.files.some((f) => f.id === id);
	}

	private publish(): void {
		this.state.set("settings.sounds", { files: this.files });
	}
}
