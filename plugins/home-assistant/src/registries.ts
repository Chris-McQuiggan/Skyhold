/**
 * Home Assistant's registries of entities, devices and areas, which say what is hidden, in which room
 * each thing is and what belongs together. They are read when the plugin starts, after a break in the
 * connection and whenever something in them has changed. Nothing is written to them.
 */
import type { RegistryEntry } from "./entities";
import { errorText } from "./mapping";

export interface HaDevice {
	id: string;
	area_id?: string | null;
	name?: string | null;
	name_by_user?: string | null;
	manufacturer?: string | null;
	model?: string | null;
}

/** They are read again once nothing has changed in them for this long. */
const READ_AFTER_MS = 1_000;
/** When they could not be read, they are tried again after this long. */
const RETRY_MS = 30_000;

export const REGISTRY_KINDS = ["entity", "device", "area"] as const;

export interface RegistriesSources {
	list: <T>(kind: (typeof REGISTRY_KINDS)[number]) => Promise<T[]>;
	/** What they say is known, or has changed. */
	onRead: (
		entries: readonly RegistryEntry[],
		devices: readonly HaDevice[],
	) => void;
	log: (message: string, fields: Record<string, unknown>) => void;
}

export class Registries {
	/** Each entity by its ID, in the area of its device when it has none of its own. */
	readonly entities = new Map<string, RegistryEntry>();
	/** The names of the areas by their IDs. */
	readonly areas = new Map<string, string>();
	private next: ReturnType<typeof setTimeout> | undefined;
	private failed = false;

	constructor(private readonly s: RegistriesSources) {}

	async read(): Promise<void> {
		try {
			const [entries, devices, areas] = await Promise.all([
				this.s.list<RegistryEntry>("entity"),
				this.s.list<HaDevice>("device"),
				this.s.list<{ area_id: string; name: string }>("area"),
			]);
			const areaOf = new Map(devices.map((d) => [d.id, d.area_id]));
			this.entities.clear();
			for (const e of entries)
				this.entities.set(e.entity_id, {
					...e,
					area_id: e.area_id ?? areaOf.get(e.device_id ?? ""),
				});
			this.areas.clear();
			for (const { area_id, name } of areas) this.areas.set(area_id, name);
			this.failed = false;
			this.s.onRead(entries, devices);
		} catch (error) {
			this.changed(RETRY_MS);
			if (this.failed) return;
			this.failed = true;
			this.s.log(
				this.entities.size
					? "Entity registry unavailable; what has changed in it is not shown"
					: "Entity registry unavailable; all included entities are shown",
				{ error: errorText(error) },
			);
		}
	}

	/** Something in them has changed, or may have. */
	changed(after = READ_AFTER_MS): void {
		clearTimeout(this.next);
		this.next = setTimeout(() => void this.read(), after);
	}

	stop(): void {
		clearTimeout(this.next);
	}
}
