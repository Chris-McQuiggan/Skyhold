/**
 * The skyhold-system protocol (ADR-032): one JSON request per line on the Unix socket, one JSON
 * reply per line. The whole allowlist of operations is here; arguments have fixed patterns, and
 * the helper never takes a path or a command from the hub.
 *
 * It also holds the kiosk settings contract the hub and the admin console share: the keys, what
 * the helper reports, and the view the hub builds from it. Nothing here needs Node, so the console
 * imports it too.
 */

export const HELPER_SOCKET = "/run/skyhold-system/socket";
export const MAX_REQUEST_BYTES = 4096;

export type HelperOp =
	| "system.reboot"
	| "logs.journal"
	| "update.install"
	| "update.rollback"
	| "update.status"
	| "kiosk.read"
	| "kiosk.try"
	| "kiosk.report"
	| "kiosk.confirm"
	| "kiosk.revert"
	| "satellite.status"
	| "satellite.install"
	| "satellite.rename"
	| "satellite.key"
	| "satellite.remove";

export interface HelperRequest {
	op: HelperOp;
	args?: Record<string, unknown>;
}

export type HelperReply =
	{ ok: true; result?: unknown } | { ok: false; code: string; message: string };

/** A release version: `1.2.3`, or a candidate `1.2.3~rc1` (Debian `~` ordering). */
export const VERSION_PATTERN =
	/^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(~[a-z0-9.]{1,16})?$/;

export interface UpdateState {
	/** The version the helper last installed, and the one before it (kept for rollback). */
	installed: string | null;
	previous: string | null;
	/** The outcome of the last install or rollback, kept across the restart it causes. */
	last: {
		op: string;
		version: string;
		ok: boolean;
		message?: string;
		at: number;
	} | null;
}

/** A release of the voice satellite, as its makers number them (ADR-048). */
export const SATELLITE_RELEASE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/;
/** What Home Assistant shows it as: nothing that means something in systemd's files. */
export const SATELLITE_NAME =
	/^[\p{L}\p{N}](?:[\p{L}\p{N} ._-]{0,38}[\p{L}\p{N}])?$/u;

/** How the last change of the satellite went. */
export interface SatelliteOutcome {
	op: "install";
	release: string;
	ok: boolean;
	message?: string;
	at: number;
}

/** The hub's own voice satellite (ADR-048). Without a release there is none. */
export interface SatelliteStatus {
	release: string | null;
	/** The release before, kept in case this one does not start. */
	previous: string | null;
	name: string | null;
	running: boolean;
	/** It is being installed, changed or removed. */
	busy: boolean;
	last: SatelliteOutcome | null;
}

export const KIOSK_EDITABLE = [
	"WLR_DRM_DEVICES",
	"SKYHOLD_OUTPUT",
	"SKYHOLD_TRANSFORM",
	"SKYHOLD_MODE",
	"SKYHOLD_SCALE",
	"SKYHOLD_TOUCH_CALIBRATION",
	"SKYHOLD_EXIT_KEY",
	"SKYHOLD_SWAY_DEBUG",
	"SKYHOLD_NOTICE",
] as const;
export type KioskKey = (typeof KIOSK_EDITABLE)[number];
/** Shown, never written. */
export const KIOSK_READ_ONLY = ["SKYHOLD_COMMAND"] as const;

/** A change: a value, `""` (set but empty, only the exit key) or `null` (remove the line). */
export type KioskPatch = Partial<Record<KioskKey, string | null>>;
export type KioskValues = Partial<
	Record<KioskKey | (typeof KIOSK_READ_ONLY)[number], string>
>;

export const TRANSFORMS = ["normal", "90", "180", "270"] as const;

/** A DRM card and its connectors, as the kernel reports them. */
export interface DrmCard {
	/** `/dev/dri/card1` */
	device: string;
	driver: string | null;
	/** The GPU the firmware used at boot (`boot_vga`), usually the one with the outputs. */
	bootVga: boolean;
	connectors: Array<{
		/** As sway names the output, for example `HDMI-A-1`. */
		name: string;
		connected: boolean;
		/** Resolutions the display offers (`3840x2160`), preferred first. */
		modes: string[];
	}>;
}

/** One kiosk.env key that a trial changes; `null` is not set. */
export interface KioskChange {
	key: string;
	from: string | null;
	to: string | null;
}

/** What the hub saw once it started with the settings being tried (`kiosk.report`). */
export interface KioskObserved {
	/** The output named in kiosk.env, or null when every output is used. */
	output: string | null;
	/** sway lists that output. */
	found: boolean;
	/** It is on and showing the hub. */
	active: boolean;
	mode: string | null;
	scale: number | null;
	transform: string | null;
	at: number;
}

export interface KioskTrial {
	startedAt: number;
	/** `starting`: waiting for the hub to report; `waiting`: for the administrator to keep it. */
	phase: "starting" | "waiting";
	/** When the kept file goes back if nothing happens. */
	deadline: number;
	changes: KioskChange[];
	observed?: KioskObserved;
}

export interface KioskOutcome {
	result: "kept" | "reverted" | "revert-failed";
	/**
	 * `confirmed` by the administrator; `not-started`: the hub did not report back in time;
	 * `not-confirmed`: it did, but nobody kept the change; `admin`: reverted from the remote.
	 */
	reason: "confirmed" | "not-started" | "not-confirmed" | "admin";
	at: number;
	startedAt: number;
	changes: KioskChange[];
	observed?: KioskObserved;
	/** The kiosk unit's last journal lines, when the hub did not start. */
	journal?: string[];
	message?: string;
}

export interface KioskStatus {
	path: string;
	exists: boolean;
	values: KioskValues;
	editable: string[];
	readOnly: string[];
	cards: DrmCard[];
	trial: KioskTrial | null;
	last: KioskOutcome | null;
	startWindowMs: number;
	confirmWindowMs: number;
}

/** An output as sway reports it (`swaymsg -t get_outputs`). */
export interface SwayOutput {
	name: string;
	/** For example `Samsung Electric Company QN55Q60`, or empty. */
	description: string;
	active: boolean;
	/** Modes in sway's form, `3840x2160@60Hz`, as sway lists them. */
	modes: string[];
	current: { mode: string | null; scale: number; transform: string } | null;
}

/** The admin remote's `kiosk.read`: the helper's status with what only the kiosk session sees. */
export interface KioskView extends KioskStatus {
	outputs: SwayOutput[];
	/** The hub's clock, so the console's countdown matches the helper's. */
	now: number;
}
