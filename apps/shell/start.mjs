#!/usr/bin/env node
// Starts the Electron shell. Clears ELECTRON_RUN_AS_NODE, which some hosts (for example editor
// extension processes) set and which would make Electron run as plain Node.js. Before starting,
// it checks that the Electron binary is installed and, on Linux, that its system libraries are
// present, and says how to fix either.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

let electron;
try {
	electron = require("electron");
} catch {
	electron = null;
}
if (!electron || !existsSync(electron)) {
	console.error(
		"Electron is not installed. Run: pnpm --filter @skyhold/shell exec install-electron",
	);
	process.exit(1);
}

if (process.platform === "linux") {
	let missing = [];
	try {
		missing = execFileSync("ldd", [electron], { encoding: "utf8" })
			.split("\n")
			.filter((line) => line.includes("not found"))
			.map((line) => line.trim().split(" ")[0]);
	} catch {
		// ldd unavailable: let Electron report problems itself.
	}
	if (missing.length) {
		console.error(
			`Electron cannot start: missing system libraries: ${missing.join(", ")}`,
		);
		console.error(
			"On Debian 13 install them with:\n  sudo apt install libgtk-3-0t64 libnss3 libgbm1 libasound2t64 libpulse0 libxss1 libxkbcommon0 libgl1 libegl1 fonts-dejavu-core",
		);
		process.exit(1);
	}
}

// Chromium plays sound through PulseAudio only when libpulse is installed; otherwise it uses
// ALSA, which has no output device under WSL (WSLg provides a PulseAudio server instead).
if (process.platform === "linux" && process.env.PULSE_SERVER) {
	let pulse = true;
	try {
		pulse = execFileSync("ldconfig", ["-p"], { encoding: "utf8" }).includes(
			"libpulse.so.0",
		);
	} catch {
		// ldconfig unavailable: assume it is there.
	}
	if (!pulse)
		console.warn(
			"No sound: PulseAudio is available but libpulse is not installed. Install it with:\n  sudo apt install libpulse0",
		);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [here, ...process.argv.slice(2)], {
	stdio: "inherit",
	env,
});
child.on("exit", (code, signal) => {
	if (code)
		console.error(`Skyhold exited with code ${code}. See the messages above.`);
	process.exit(signal ? 1 : (code ?? 0));
});
