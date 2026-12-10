/**
 * The kiosk host settings in `/etc/skyhold/kiosk.env` (ADR-032): what the admin
 * remote may change through the helper, how each value is checked, and how the file is rewritten.
 *
 * Only the keys in KIOSK_EDITABLE can be written. `SKYHOLD_COMMAND` (the program the session
 * runs) and any other line are never touched. A value is checked against a fixed pattern, and the
 * GPU and output are also checked against what the kernel reports in `/sys/class/drm`, so the
 * helper refuses an option that cannot work even if the hub asks for it.
 */
import { readFile, readdir, readlink } from "node:fs/promises";
import { basename, join } from "node:path";

import {
	KIOSK_EDITABLE,
	KIOSK_READ_ONLY,
	TRANSFORMS,
	type DrmCard,
	type KioskKey,
	type KioskPatch,
	type KioskValues,
} from "./protocol";

export const SCALE_MIN = 0.5;
export const SCALE_MAX = 4;

const read = (path: string) =>
	readFile(path, "utf8").then(
		(s) => s.trim(),
		() => null,
	);

/** Every `/sys/class/drm/cardN` with its connectors. */
export async function scanDrm(sysRoot = "/sys/class/drm"): Promise<DrmCard[]> {
	const names = await readdir(sysRoot).catch(() => [] as string[]);
	const cards = names.filter((n) => /^card[0-9]{1,2}$/.test(n)).sort();
	const out: DrmCard[] = [];
	for (const card of cards) {
		const dir = join(sysRoot, card);
		const driver = await readlink(join(dir, "device", "driver")).then(
			(p) => basename(p),
			() => null,
		);
		const connectors: DrmCard["connectors"] = [];
		for (const n of names) {
			if (!n.startsWith(`${card}-`)) continue;
			const name = n.slice(card.length + 1);
			if (!/^[A-Za-z0-9-]{1,32}$/.test(name)) continue;
			const status = await read(join(sysRoot, n, "status"));
			const modes = ((await read(join(sysRoot, n, "modes"))) ?? "")
				.split("\n")
				.map((m) => m.trim())
				.filter((m) => /^[0-9]{2,5}x[0-9]{2,5}$/.test(m));
			connectors.push({
				name,
				connected: status === "connected",
				modes: [...new Set(modes)],
			});
		}
		out.push({
			device: `/dev/dri/${card}`,
			driver,
			bootVga: (await read(join(dir, "device", "boot_vga"))) === "1",
			connectors,
		});
	}
	return out;
}

/** Unquote one value as systemd's EnvironmentFile does for the forms this file uses. */
function unquote(raw: string): string {
	const v = raw.trim();
	if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0])
		return v.slice(1, -1).replace(/\\(.)/g, "$1");
	return v;
}

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

/** The values set in the file (a later line wins, as in systemd). Comments are ignored. */
export function parseKioskEnv(text: string): KioskValues {
	const known = new Set<string>([...KIOSK_EDITABLE, ...KIOSK_READ_ONLY]);
	const values: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const m = LINE.exec(line);
		if (m && known.has(m[1]!)) values[m[1]!] = unquote(m[2]!);
	}
	return values;
}

/** Quote a checked value for the file. Checked values never hold `"`, `\`, `$` or a newline. */
function quote(value: string): string {
	return /^[A-Za-z0-9_+./:@-]*$/.test(value) ? value : `"${value}"`;
}

/**
 * The file with the patch applied. Each changed key's first active line is replaced and later
 * ones removed; a new key goes after its commented example (`# KEY=`) when there is one, else at
 * the end. Comments and every other line stay as they are.
 */
export function renderKioskEnv(text: string, patch: KioskPatch): string {
	const lines = text.length ? text.replace(/\n$/, "").split("\n") : [];
	for (const [key, value] of Object.entries(patch) as Array<
		[KioskKey, string | null]
	>) {
		const active = lines
			.map((l, i) => (LINE.exec(l)?.[1] === key ? i : -1))
			.filter((i) => i >= 0);
		const line = value === null ? null : `${key}=${quote(value)}`;
		if (active.length) {
			for (const i of active.slice(1).reverse()) lines.splice(i, 1);
			if (line === null) lines.splice(active[0]!, 1);
			else lines[active[0]!] = line;
			continue;
		}
		if (line === null) continue;
		const example = lines.findIndex((l) => new RegExp(`^#\\s*${key}=`).test(l));
		if (example >= 0) lines.splice(example + 1, 0, line);
		else lines.push(line);
	}
	return `${lines.join("\n")}\n`;
}

export class KioskInvalid extends Error {
	constructor(readonly problems: string[]) {
		super(`Kiosk settings not valid: ${problems.join("; ")}`);
		this.name = "KioskInvalid";
	}
}

const NUMBER = /^-?[0-9]{1,4}(\.[0-9]{1,6})?$/;
const SAFE_TEXT = /^[^"'\\$`\p{Cc}]{1,120}$/u;

/**
 * Check a patch against fixed patterns and the hardware. `current` is the file's values, so the
 * output is checked against the GPU that will be in use after the patch.
 */
export function checkKioskPatch(
	raw: unknown,
	current: KioskValues,
	cards: DrmCard[],
): KioskPatch {
	if (!raw || typeof raw !== "object" || Array.isArray(raw))
		throw new KioskInvalid(["set must be an object"]);
	const problems: string[] = [];
	const patch: KioskPatch = {};
	const editable = new Set<string>(KIOSK_EDITABLE);
	for (const [key, value] of Object.entries(raw)) {
		if (!editable.has(key)) {
			problems.push(`${key} cannot be changed here`);
			continue;
		}
		if (value !== null && typeof value !== "string") {
			problems.push(`${key} must be text or null`);
			continue;
		}
		patch[key as KioskKey] = value;
	}
	if (!Object.keys(patch).length && !problems.length)
		problems.push("nothing to change");
	const after = { ...current, ...patch };
	// Set to a value to check; "" is refused below for every key but the exit key.
	const has = (k: KioskKey) =>
		Object.hasOwn(patch, k) && patch[k] !== null && patch[k] !== "";

	// The GPU: one or more card devices that have display connectors.
	const gpus = (after.WLR_DRM_DEVICES ?? "").split(":").filter(Boolean);
	if (has("WLR_DRM_DEVICES")) {
		if (!gpus.length) problems.push("WLR_DRM_DEVICES is empty");
		for (const g of gpus) {
			const card = cards.find((c) => c.device === g);
			if (!/^\/dev\/dri\/card[0-9]{1,2}$/.test(g) || !card)
				problems.push(`${g} is not a GPU on this host`);
			else if (!card.connectors.length)
				problems.push(`${g} has no display outputs`);
		}
	}
	const inUse = gpus.length
		? cards.filter((c) => gpus.includes(c.device))
		: cards;
	const connector = (name: string) =>
		inUse.flatMap((c) => c.connectors).find((x) => x.name === name);

	if (has("SKYHOLD_OUTPUT")) {
		const o = patch.SKYHOLD_OUTPUT!;
		const c = connector(o);
		if (!/^[A-Za-z0-9-]{1,32}$/.test(o) || !c)
			problems.push(`${o} is not an output of the GPU in use`);
		else if (!c.connected) problems.push(`${o} has no display connected`);
	}
	if (
		has("SKYHOLD_TRANSFORM") &&
		!(TRANSFORMS as readonly string[]).includes(patch.SKYHOLD_TRANSFORM!)
	)
		problems.push("SKYHOLD_TRANSFORM must be normal, 90, 180 or 270");
	if (has("SKYHOLD_MODE")) {
		const m = /^([0-9]{3,5}x[0-9]{3,5})(@[0-9]{1,3}(\.[0-9]{1,3})?Hz)?$/.exec(
			patch.SKYHOLD_MODE!,
		);
		const out = after.SKYHOLD_OUTPUT
			? connector(after.SKYHOLD_OUTPUT)
			: undefined;
		if (!m) problems.push("SKYHOLD_MODE must look like 3840x2160@30Hz");
		else if (!after.SKYHOLD_OUTPUT)
			problems.push("SKYHOLD_MODE needs SKYHOLD_OUTPUT");
		else if (out?.modes.length && !out.modes.includes(m[1]!))
			problems.push(
				`${after.SKYHOLD_OUTPUT} does not offer ${m[1]} (it offers ${out.modes.slice(0, 6).join(", ")})`,
			);
	}
	if (has("SKYHOLD_SCALE")) {
		const s = patch.SKYHOLD_SCALE!;
		if (!/^[0-9](\.[0-9]{1,3})?$/.test(s) || +s < SCALE_MIN || +s > SCALE_MAX)
			problems.push(`SKYHOLD_SCALE must be ${SCALE_MIN} to ${SCALE_MAX}`);
	}
	if (has("SKYHOLD_TOUCH_CALIBRATION")) {
		const parts = patch.SKYHOLD_TOUCH_CALIBRATION!.split(" ");
		if (parts.length !== 6 || !parts.every((p) => NUMBER.test(p)))
			problems.push("SKYHOLD_TOUCH_CALIBRATION must be six numbers");
	}
	if (Object.hasOwn(patch, "SKYHOLD_EXIT_KEY")) {
		// "" binds nothing, and setup keeps it; null would let setup put the default back.
		const k = patch.SKYHOLD_EXIT_KEY;
		if (
			k !== null &&
			k !== "" &&
			!/^([A-Za-z0-9_]{1,16}\+){0,4}[A-Za-z0-9_]{1,24}$/.test(k!)
		)
			problems.push(
				"SKYHOLD_EXIT_KEY must be a sway key combination such as ctrl+shift+Escape",
			);
	}
	for (const k of KIOSK_EDITABLE)
		if (k !== "SKYHOLD_EXIT_KEY" && patch[k] === "")
			problems.push(`${k} cannot be empty (remove it instead)`);
	if (has("SKYHOLD_SWAY_DEBUG") && patch.SKYHOLD_SWAY_DEBUG !== "1")
		problems.push("SKYHOLD_SWAY_DEBUG must be 1");
	if (has("SKYHOLD_NOTICE") && !SAFE_TEXT.test(patch.SKYHOLD_NOTICE!))
		problems.push(
			"SKYHOLD_NOTICE must be one line of up to 120 characters without quotes, \\, $ or `",
		);
	if (problems.length) throw new KioskInvalid(problems);
	return patch;
}
