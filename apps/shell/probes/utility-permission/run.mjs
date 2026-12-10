#!/usr/bin/env node
// Starts the probe with the workspace's Electron, with ELECTRON_RUN_AS_NODE cleared.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const electron = createRequire(new URL("../../package.json", import.meta.url))(
	"electron",
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
spawn(electron, [dirname(fileURLToPath(import.meta.url))], {
	stdio: "inherit",
	env,
}).on("exit", (code) => process.exit(code ?? 0));
