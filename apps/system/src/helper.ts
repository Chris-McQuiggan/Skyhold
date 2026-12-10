/**
 * skyhold-system (ADR-032): the root helper. systemd starts it through
 * `skyhold-system.socket` (file descriptor 3), and the packaged Electron runs it as Node.js
 * (`ELECTRON_RUN_AS_NODE=1`). For development, `--socket <path>` listens on a path instead.
 */
import { chmodSync, rmSync } from "node:fs";
import { createHelper, DEFAULT_PATHS, execRunner } from "./operations";
import { createHelperServer } from "./server";
import { debianArch } from "./verify";

const log = (message: string) => console.log(`skyhold-system: ${message}`);
const arch = debianArch();
if (!arch) {
	console.error("skyhold-system: unsupported architecture");
	process.exit(1);
}

const handle = createHelper({
	run: execRunner,
	paths: DEFAULT_PATHS,
	arch,
	log,
});
const server = createHelperServer(handle, {
	idleMs: 120_000,
	onIdle: () => server.close(() => process.exit(0)),
	keepAlive: handle.busy,
});
// A kiosk trial left open when the helper last exited: carry on, or revert it if overdue.
void handle.resume().catch((e) => log(`kiosk trial: ${(e as Error).message}`));

const activated =
	process.env.LISTEN_FDS === "1" &&
	process.env.LISTEN_PID === String(process.pid);
const socketArg = process.argv.indexOf("--socket");
if (activated) {
	server.listen({ fd: 3 }, () => log("ready (socket activation)"));
} else if (socketArg > 0 && process.argv[socketArg + 1]) {
	const path = process.argv[socketArg + 1]!;
	rmSync(path, { force: true });
	server.listen(path, () => {
		chmodSync(path, 0o660);
		log(`ready on ${path}`);
	});
} else {
	console.error(
		"skyhold-system: start it through skyhold-system.socket, or with --socket <path>",
	);
	process.exit(2);
}
