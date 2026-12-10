/**
 * Kiosk settings in the console (ADR-032): the shapes `kiosk.read` returns and the
 * choices the page offers. Every choice comes from what the host reports, so the page never
 * offers a GPU without outputs, an output with nothing connected, a mode the display does not
 * list, or a scale that leaves too little room for the panel.
 */
import {
	KIOSK_EDITABLE,
	type DrmCard,
	type KioskChange,
	type KioskKey,
	type KioskObserved,
	type KioskView,
} from "@skyhold/system/protocol";

export type KioskDraft = Record<KioskKey, string | null>;

export const SCALES = ["1", "1.25", "1.5", "1.75", "2", "2.5", "3"] as const;
/** Below this many logical pixels on the short side, the panel's layout does not fit. */
export const MIN_LOGICAL_PX = 480;
export const EXIT_KEYS = [
	"ctrl+shift+Escape",
	"ctrl+alt+Escape",
	"super+shift+Escape",
] as const;
export const IDENTITY_CALIBRATION = "1 0 0 0 1 0";

export function draftFrom(view: KioskView): KioskDraft {
	return Object.fromEntries(
		KIOSK_EDITABLE.map((k) => [k, view.values[k] ?? null]),
	) as KioskDraft;
}

/** The keys that differ from the file, as `kiosk.apply` takes them. */
export function patchOf(
	saved: KioskDraft,
	draft: KioskDraft,
): Partial<KioskDraft> {
	return Object.fromEntries(
		KIOSK_EDITABLE.filter((k) => saved[k] !== draft[k]).map((k) => [
			k,
			draft[k],
		]),
	);
}

/** GPUs that can show anything: those with display connectors. */
export const usableCards = (cards: DrmCard[]) =>
	cards.filter((c) => c.connectors.length);

const gpusOf = (draft: KioskDraft) =>
	(draft.WLR_DRM_DEVICES ?? "").split(":").filter(Boolean);

export interface OutputChoice {
	name: string;
	description: string;
	/** Resolutions from the kernel, preferred first. */
	resolutions: string[];
	/** Modes with refresh rates from sway, when sway can see the output. */
	modes: string[];
}

/** Connected outputs of the GPU that will be in use. */
export function outputChoices(
	view: KioskView,
	draft: KioskDraft,
): OutputChoice[] {
	const gpus = gpusOf(draft);
	const cards = usableCards(view.cards).filter(
		(c) => !gpus.length || gpus.includes(c.device),
	);
	return cards.flatMap((c) =>
		c.connectors
			.filter((x) => x.connected)
			.map((x) => {
				const sway = view.outputs.find((o) => o.name === x.name);
				return {
					name: x.name,
					description: sway?.description ?? "",
					resolutions: x.modes,
					modes: sway?.modes ?? [],
				};
			}),
	);
}

const LAPTOP = /^(eDP|LVDS|DSI)-/;

/** After a GPU change: the output to use on it (an external one first, as setup chooses). */
export function pickOutput(choices: OutputChoice[]): string | null {
	return (
		choices.find((c) => !LAPTOP.test(c.name))?.name ?? choices[0]?.name ?? null
	);
}

/** Modes to offer for an output: sway's, with refresh rates, else the kernel's resolutions. */
export function modeChoices(output: OutputChoice | undefined): string[] {
	if (!output) return [];
	return output.modes.length ? output.modes : output.resolutions;
}

const resolutionOf = (mode: string | null | undefined) => {
	const m = /^([0-9]+)x([0-9]+)/.exec(mode ?? "");
	return m ? { w: +m[1]!, h: +m[2]! } : null;
};

/** The resolution the output will run at: the chosen mode, else its preferred one. */
export function effectiveResolution(
	draft: KioskDraft,
	output: OutputChoice | undefined,
): { w: number; h: number } | null {
	if (draft.SKYHOLD_MODE) return resolutionOf(draft.SKYHOLD_MODE);
	return resolutionOf(output?.resolutions[0] ?? output?.modes[0]);
}

/** The size the panel's layout gets at a scale, after rotation; null when unknown. */
export function logicalSize(
	res: { w: number; h: number } | null,
	transform: string | null,
	scale: string,
): { w: number; h: number } | null {
	if (!res) return null;
	const portrait = transform === "90" || transform === "270";
	const w = Math.round((portrait ? res.h : res.w) / +scale);
	const h = Math.round((portrait ? res.w : res.h) / +scale);
	return { w, h };
}

/** Scales that leave the layout enough room; the saved one is always kept. */
export function scaleChoices(
	res: { w: number; h: number } | null,
	transform: string | null,
	saved: string | null,
): string[] {
	const list: string[] = SCALES.filter((s) => {
		const size = logicalSize(res, transform, s);
		return !size || Math.min(size.w, size.h) >= MIN_LOGICAL_PX;
	});
	if (saved && !list.includes(saved)) list.push(saved);
	return list.sort((a, b) => +a - +b);
}

/** `ctrl+shift+Escape` as `Ctrl + Shift + Esc`. */
export function keyLabel(key: string): string {
	const names: Record<string, string> = {
		ctrl: "Ctrl",
		shift: "Shift",
		alt: "Alt",
		super: "Super",
		mod4: "Super",
		escape: "Esc",
		backspace: "Backspace",
	};
	return key
		.split("+")
		.map((p) => names[p.toLowerCase()] ?? p)
		.join(" + ");
}

/** Offsets (as fractions of width and height) in a calibration matrix "a b c d e f". */
export function offsetsOf(matrix: string | null): { x: number; y: number } {
	const p = (matrix ?? IDENTITY_CALIBRATION).split(" ").map(Number);
	return { x: p[2] ?? 0, y: p[5] ?? 0 };
}

/** The matrix with new offsets, keeping any other values it had. */
export function withOffsets(
	matrix: string | null,
	x: number,
	y: number,
): string {
	const p = (matrix ?? IDENTITY_CALIBRATION).split(" ");
	const n = (v: number) => String(Math.round(v * 1e6) / 1e6);
	p[2] = n(x);
	p[5] = n(y);
	return p.join(" ");
}

/** What differs between the settings being tried and what the hub then saw. */
export function mismatches(
	changes: KioskChange[],
	observed: KioskObserved | undefined,
	values: KioskView["values"],
): Array<{ key: string; params: Record<string, string> }> {
	if (!observed) return [];
	const out: Array<{ key: string; params: Record<string, string> }> = [];
	const name = observed.output ?? "";
	if (!observed.found) return [{ key: "notFound", params: { name } }];
	if (!observed.active) return [{ key: "notActive", params: { name } }];
	const wanted = (k: string) =>
		changes.find((c) => c.key === k)?.to ?? values[k as KioskKey] ?? null;
	const mode = wanted("SKYHOLD_MODE");
	if (mode && observed.mode && !sameMode(mode, observed.mode))
		out.push({ key: "mode", params: { wanted: mode, got: observed.mode } });
	const transform = wanted("SKYHOLD_TRANSFORM") ?? "normal";
	if (observed.transform && observed.transform !== transform)
		out.push({
			key: "transform",
			params: { wanted: transform, got: observed.transform },
		});
	const scale = wanted("SKYHOLD_SCALE") ?? "1";
	if (observed.scale !== null && Math.abs(observed.scale - +scale) > 0.001)
		out.push({
			key: "scale",
			params: { wanted: scale, got: String(observed.scale) },
		});
	return out;
}

/** `1920x1080` matches `1920x1080@60Hz`. Rates match to 0.005 Hz: 29.97 is not 30. */
function sameMode(wanted: string, got: string): boolean {
	const [wr, wh] = wanted.split("@");
	const [gr, gh] = got.split("@");
	if (wr !== gr) return false;
	if (!wh || !gh) return true;
	return Math.abs(parseFloat(wh) - parseFloat(gh)) < 0.005;
}

const SEEN_KEY = "skyhold.kioskOutcomeSeen";
/** The undone change the administrator has already read about (this browser only). */
export function outcomeSeen(at: number): boolean {
	try {
		return localStorage.getItem(SEEN_KEY) === String(at);
	} catch {
		return false;
	}
}
export function markOutcomeSeen(at: number): void {
	try {
		localStorage.setItem(SEEN_KEY, String(at));
	} catch {
		// Then the banner shows again next time; nothing else depends on it.
	}
}

/** Seconds as `1:05`. */
export function countdown(ms: number): string {
	const s = Math.max(0, Math.ceil(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
