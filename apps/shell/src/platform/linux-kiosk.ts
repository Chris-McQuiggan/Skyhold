/**
 * `linux-kiosk` platform adapter (design 7.2) for the appliance. Display power goes through
 * sway's IPC as the kiosk user (`swaymsg output <name> power on|off`, ADR-027); brightness is
 * left to software dimming. Root work (reboot) goes to the skyhold-system helper (ADR-032);
 * without the helper, reboot reports unsupported and display power still works.
 * Audio goes through PipeWire (pipewire.ts). Touch calibration is vx and reports unsupported.
 */
import { execFile } from "node:child_process";
import type { PlatformAdapter, UpdateInfo } from "@skyhold/core";
import { pipewireAudio } from "./pipewire";
import type { HelperClient } from "../system/helper-client";

export type Exec = (command: string, args: string[]) => Promise<void>;

const execSimple: Exec = (command, args) =>
	new Promise((resolve, reject) =>
		execFile(command, args, { timeout: 10_000 }, (error) =>
			error ? reject(error) : resolve(),
		),
	);

export function createLinuxKiosk(options: {
	helper: HelperClient | null;
	/** The sway output that shows the hub (SKYHOLD_OUTPUT), or every output. */
	output?: string;
	checkUpdates: () => Promise<UpdateInfo>;
	exec?: Exec;
}): PlatformAdapter {
	const exec = options.exec ?? execSimple;
	const output =
		options.output && /^[A-Za-z0-9_-]+$/.test(options.output)
			? options.output
			: "*";
	const unsupported = () => Promise.reject(new Error("unsupported"));
	return {
		name: "linux-kiosk",
		display: {
			setPower: (on) =>
				exec("swaymsg", ["output", output, "power", on ? "on" : "off"]),
			setBrightness: unsupported,
		},
		audio: pipewireAudio(),
		touch: { applyCalibration: unsupported },
		system: {
			reboot: async () => {
				if (!options.helper)
					throw new Error("The skyhold-system helper is not installed");
				await options.helper.call("system.reboot");
			},
			checkUpdates: options.checkUpdates,
		},
	};
}
