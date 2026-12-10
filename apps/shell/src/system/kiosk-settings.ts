/**
 * Kiosk host settings from the admin remote (ADR-032). The skyhold-system helper
 * owns `/etc/skyhold/kiosk.env`, its checks and the automatic revert; the hub adds what only the
 * kiosk session can see, sway's outputs with their modes, and tells the helper once it has started
 * with settings being tried.
 */
import { execFile } from "node:child_process";
import type {
	KioskObserved,
	KioskOutcome,
	KioskStatus,
	KioskTrial,
	KioskView,
	SwayOutput,
} from "@skyhold/system/protocol";
import type { HelperClient } from "./helper-client";

export type ReadStdout = (command: string, args: string[]) => Promise<string>;

const readStdout: ReadStdout = (command, args) =>
	new Promise((resolve, reject) =>
		execFile(command, args, { timeout: 10_000 }, (error, stdout) =>
			error ? reject(error) : resolve(String(stdout)),
		),
	);

interface RawMode {
	width: number;
	height: number;
	refresh: number;
}
/** sway counts refresh in mHz: 59940 is `59.94Hz`, the form `output mode` accepts. */
const modeString = (m: RawMode) =>
	`${m.width}x${m.height}@${Math.round(m.refresh) / 1000}Hz`;

export function parseSwayOutputs(json: string): SwayOutput[] {
	const raw = JSON.parse(json) as Array<Record<string, unknown>>;
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((o) => typeof o.name === "string")
		.map((o) => {
			const modes = Array.isArray(o.modes) ? (o.modes as RawMode[]) : [];
			const current = o.current_mode as RawMode | undefined;
			const description = [o.make, o.model]
				.filter((x) => typeof x === "string" && x && x !== "Unknown")
				.join(" ");
			return {
				name: o.name as string,
				description,
				active: o.active === true,
				modes: [...new Set(modes.map(modeString))],
				current: o.active
					? {
							mode: current ? modeString(current) : null,
							scale: typeof o.scale === "number" ? o.scale : 1,
							transform:
								typeof o.transform === "string" ? o.transform : "normal",
						}
					: null,
			};
		});
}

export async function swayOutputs(
	read: ReadStdout = readStdout,
): Promise<SwayOutput[]> {
	try {
		return parseSwayOutputs(
			await read("swaymsg", ["-t", "get_outputs", "--raw"]),
		);
	} catch {
		return [];
	}
}

/** What the hub sees of the output named in kiosk.env (or the first active one). */
export function observe(
	outputs: SwayOutput[],
	configured: string | undefined,
): Omit<KioskObserved, "at"> {
	const o = configured
		? outputs.find((x) => x.name === configured)
		: outputs.find((x) => x.active);
	const transform = o?.current?.transform;
	return {
		output: configured ?? o?.name ?? null,
		found: !!o,
		active: !!o?.active,
		mode: o?.current?.mode ?? null,
		scale: o?.current?.scale ?? null,
		transform:
			transform && ["normal", "90", "180", "270"].includes(transform)
				? transform
				: null,
	};
}

export interface KioskSettings {
	read(): Promise<KioskView>;
	apply(set: Record<string, string | null>): Promise<KioskTrial>;
	confirm(): Promise<KioskOutcome>;
	revert(): Promise<KioskOutcome>;
	/** At start-up, once the panel has loaded: tell the helper the hub is up. */
	reportStarted(): Promise<void>;
}

export function kioskSettings(
	helper: HelperClient,
	options: { env: NodeJS.ProcessEnv; read?: ReadStdout; now?: () => number },
): KioskSettings {
	const now = options.now ?? Date.now;
	return {
		async read() {
			const [status, outputs] = await Promise.all([
				helper.call<KioskStatus>("kiosk.read"),
				swayOutputs(options.read),
			]);
			return { ...status, outputs, now: now() };
		},
		apply: (set) => helper.call<KioskTrial>("kiosk.try", { set }),
		confirm: () => helper.call<KioskOutcome>("kiosk.confirm"),
		revert: () => helper.call<KioskOutcome>("kiosk.revert"),
		async reportStarted() {
			const outputs = await swayOutputs(options.read);
			await helper.call("kiosk.report", {
				observed: observe(outputs, options.env.SKYHOLD_OUTPUT),
			});
		},
	};
}
