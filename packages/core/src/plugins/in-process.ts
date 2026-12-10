/**
 * Runs a plugin definition in the same process behind an `SdkConnection`, with messages
 * structured-cloned and delivered asynchronously as a utility process would. For tests and the
 * browser development harness only: it gives no isolation (ADR-012).
 */
import {
	createMediaChannelPair,
	runPlugin,
	type PluginDefinition,
} from "@skyhold/sdk";
import type { PluginInstanceConfig, SdkConnection } from "./host";

export interface InProcessConnection extends SdkConnection {
	/** Simulate the process exiting. */
	crash(reason?: string): void;
}

export function inProcessConnection(
	definition: PluginDefinition,
	options: { media?: boolean } = {},
): InProcessConnection {
	const toPlugin: Array<(m: unknown) => void> = [];
	const toHost: Array<(m: unknown) => void> = [];
	const exits: Array<(r: string) => void> = [];
	let alive = true;
	const [hostSide, pluginSide] = options.media
		? createMediaChannelPair()
		: [undefined, undefined];
	runPlugin(definition, {
		send: (m) =>
			alive &&
			queueMicrotask(() => toHost.forEach((l) => l(structuredClone(m)))),
		onMessage: (l) => toPlugin.push(l),
		onMediaChannel: (l) => {
			if (pluginSide) l(pluginSide);
		},
	});
	return {
		send: (m) => {
			if (!alive) return;
			queueMicrotask(() => toPlugin.forEach((l) => l(structuredClone(m))));
		},
		onMessage: (l) => toHost.push(l),
		onExit: (l) => exits.push(l),
		kill: () => {
			alive = false;
		},
		crash: (reason = "crashed") => {
			alive = false;
			exits.forEach((l) => l(reason));
		},
		...(hostSide ? { media: hostSide } : {}),
	};
}

/** A launcher that starts each configured plugin id from a definition factory. */
export function inProcessLauncher(
	definitions: Record<
		string,
		(config: PluginInstanceConfig) => PluginDefinition
	>,
	options: { media?: boolean } = {},
): (config: PluginInstanceConfig) => SdkConnection {
	return (config) => {
		const make = definitions[config.pluginId];
		if (!make) throw new Error(`No in-process plugin ${config.pluginId}`);
		return inProcessConnection(make(config), options);
	};
}
