/**
 * Starts the admin remote from the main process (ADR-031): the admin host in this process, and
 * the admin server in a supervised Electron utility process connected by a dedicated
 * MessageChannel. Its state goes to `settings.adminRemote` only.
 */
import type { Core, DocumentStore } from "@skyhold/core";
import { MessageChannelMain, utilityProcess } from "electron";
import type { HostConfig } from "../config";
import { ENV_ALLOWLIST } from "../security";
import { adminSettings } from "./config";
import { AdminHost } from "./host";
import { hubServices, type HubDeps } from "./hub-services";
import type { HostToServer, ServerToHost } from "./protocol";
import { AdminRemote, type ServerProcess } from "./remote";

export interface StartAdminOptions extends Omit<
	HubDeps,
	"restartAdmin" | "remoteState"
> {
	documents: DocumentStore;
	serverEntry: string;
	staticRoot: string;
}

function launchServer(
	entry: string,
	log: (line: string) => void,
): ServerProcess {
	const env: Record<string, string> = {};
	for (const key of ENV_ALLOWLIST)
		if (process.env[key]) env[key] = process.env[key]!;
	const child = utilityProcess.fork(entry, [], {
		serviceName: "admin-server",
		env,
		stdio: "pipe",
	});
	child.stdout?.on("data", (d: Buffer) =>
		log(`[admin-server] ${d.toString().trimEnd()}`),
	);
	child.stderr?.on("data", (d: Buffer) =>
		log(`[admin-server] ${d.toString().trimEnd()}`),
	);
	const { port1, port2 } = new MessageChannelMain();
	child.once("spawn", () => child.postMessage({ adminPort: true }, [port2]));
	port1.start();
	return {
		post: (m: HostToServer) => port1.postMessage(m),
		onMessage: (l) => port1.on("message", (e) => l(e.data as ServerToHost)),
		onExit: (l) => child.once("exit", (code) => l(code)),
		kill: () => {
			child.kill();
			port1.close();
		},
	};
}

export function startAdmin(o: StartAdminOptions): {
	host: AdminHost;
	remote: AdminRemote;
} {
	const core: Core = o.core;
	const log = core.log.child("admin");
	const settings = () => adminSettings(o.getConfig().admin);
	let remote: AdminRemote | null = null;
	const services = hubServices({
		...o,
		restartAdmin: () => remote?.restart(),
		remoteState: () => remote?.current() ?? { state: "off", urls: [] },
	});
	const host = new AdminHost({
		services,
		documents: o.documents,
		settings,
		log,
	});
	// A forgotten admin password is reset from the host only (admin remote design).
	if ((o.env ?? process.env).SKYHOLD_RESET_ADMIN === "1") {
		host.account.reset();
		host.sessions.revokeAll();
		log.warn(
			"Admin password reset from the host: sign in with the initial password",
		);
	}
	remote = new AdminRemote({
		host,
		settings,
		launch: () => launchServer(o.serverEntry, (line) => console.log(line)),
		staticRoot: o.staticRoot,
		log,
		report: (state) => core.host.setAdminRemote(state),
	});
	remote.start();
	return { host, remote };
}

export type { HostConfig };
