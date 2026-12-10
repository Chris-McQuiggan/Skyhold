/**
 * Launches plugin instances in Electron utility processes (ADR-012), one per instance, with the
 * Node.js permission model given through NODE_OPTIONS: writes only to the instance's data
 * directory, no child processes or workers. Reads are not confined by this Electron version
 * (reduced guarantee accepted for v1, ADR-012). The environment is stripped to an allowlist;
 * credentials travel only in the `hello` request.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PluginInstanceConfig, SdkConnection } from "@skyhold/core";
import { MessageChannelMain, utilityProcess } from "electron";
import { ENV_ALLOWLIST } from "./security";

type JsonRpcMessage = Parameters<SdkConnection["send"]>[0];

export function permissionFlags(entry: string, dataDir: string): string {
	const quote = (p: string) => (/\s/.test(p) ? `"${p}"` : p);
	return [
		"--permission",
		`--allow-fs-read=${quote(dirname(entry))}`,
		`--allow-fs-read=${quote(dataDir)}`,
		`--allow-fs-write=${quote(dataDir)}`,
	].join(" ");
}

export function utilityLauncher(log: (line: string) => void) {
	return (config: PluginInstanceConfig): SdkConnection => {
		mkdirSync(config.dataDir, { recursive: true });
		const env: Record<string, string> = {
			NODE_OPTIONS: permissionFlags(config.entry, config.dataDir),
		};
		for (const key of ENV_ALLOWLIST)
			if (process.env[key]) env[key] = process.env[key]!;
		const child = utilityProcess.fork(config.entry, [], {
			serviceName: `plugin:${config.instanceId}`,
			env,
			stdio: "pipe",
		});
		const prefix = `[plugin:${config.instanceId}]`;
		child.stdout?.on("data", (d: Buffer) =>
			log(`${prefix} ${d.toString().trimEnd()}`),
		);
		child.stderr?.on("data", (d: Buffer) =>
			log(`${prefix} ${d.toString().trimEnd()}`),
		);
		// A second port carries media frames, so the JSON-RPC port stays JSON-only (ADR-019).
		const { port1: media, port2: pluginMedia } = new MessageChannelMain();
		let spawned = false;
		const queue: JsonRpcMessage[] = [];
		child.once("spawn", () => {
			spawned = true;
			child.postMessage({ skyMediaPort: true }, [pluginMedia]);
			for (const m of queue.splice(0)) child.postMessage(m);
		});
		child.once("exit", () => media.close());
		return {
			media: {
				post: (frame) => media.postMessage(frame),
				onFrame: (listener) => {
					media.on("message", (event) => listener(event.data));
					media.start();
				},
			},
			send: (m) => (spawned ? child.postMessage(m) : queue.push(m)),
			onMessage: (listener) => child.on("message", listener),
			onExit: (listener) =>
				child.once("exit", (code) => listener(`code ${code}`)),
			kill: () => {
				child.kill();
			},
			pid: () => child.pid,
		};
	};
}
