/**
 * DLNA cast target (docs/plugins/dlna.md): the hub as a UPnP AV MediaRenderer:1. SSDP, the
 * descriptions, SOAP control and GENA events are answered here; playback is the hub's cast
 * session (`cast.*`, design 4.6), with media proxied through the media path (ADR-019).
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import {
	hostname,
	networkInterfaces,
	type NetworkInterfaceInfo,
} from "node:os";
import { join } from "node:path";
import type {
	PluginContext,
	PluginDefinition,
	ProbeResult,
} from "@skyhold/sdk";
import { healthReason, hubReasons } from "@skyhold/sdk";
import { privateInterfaces, senderAllowed, type Cidr4 } from "./access";
import { createFetcher } from "./fetcher";
import { Gena } from "./gena";
import { createRendererServer } from "./http";
import { Renderer } from "./renderer";
import { Senders } from "./senders";
import { parseSettings } from "./settings";
import { Ssdp } from "./ssdp";
import packageJson from "../package.json";

export const PLUGIN_ID = "dlna";
export const VERSION = packageJson.version;

export interface DlnaDeps {
	interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
	/** Skip SSDP (tests). */
	noSsdp?: boolean;
}

/** The device UUID, stored so senders keep recognising the hub across restarts. */
export function deviceUuid(dataDir: string): string {
	const file = join(dataDir, "uuid");
	try {
		const v = readFileSync(file, "utf8").trim();
		if (/^[0-9a-f-]{36}$/.test(v)) return v;
	} catch {
		// First start.
	}
	const v = randomUUID();
	mkdirSync(dataDir, { recursive: true });
	writeFileSync(file, v);
	return v;
}

export function createDlnaPlugin(deps: DlnaDeps = {}): PluginDefinition {
	const ifaces = deps.interfaces ?? networkInterfaces;
	let renderer: Renderer | null = null;
	let server: Server | null = null;
	let ssdp: Ssdp | null = null;
	let gena: Gena | null = null;
	let retry: ReturnType<typeof setInterval> | null = null;

	async function start(ctx: PluginContext): Promise<void> {
		let settings;
		try {
			settings = parseSettings(ctx.settings);
		} catch (error) {
			ctx.health("down", hubReasons.settings((error as Error).message));
			return;
		}
		const uuid = deviceUuid(ctx.dataDir);
		const local = () => privateInterfaces(ifaces(), settings.interfaces);
		const own = (): Cidr4[] => local().map((i) => i.cidr);
		const allowed = (address: string) =>
			senderAllowed(address, {
				own: own(),
				extra: settings.extraSubnets,
				only: settings.onlyAddresses,
			});
		const friendlyName = settings.name ?? `Skyhold (${hostname()})`;
		const log = (
			level: "info" | "warn",
			message: string,
			data?: Record<string, unknown>,
		) => ctx.log(level, message, data);
		const fetcher = createFetcher({
			ownAddresses: () => local().map((i) => i.address),
		});
		gena = new Gena({
			variables: (service) => renderer!.events(service),
			callbackAllowed: allowed,
		});
		renderer = new Renderer({
			fetcher,
			cast: ctx.cast,
			videoCasts: settings.videoCasts,
			senders: new Senders({
				enabled: settings.askNewSenders,
				dataDir: ctx.dataDir,
				ask: (address, sender) => ctx.cast.authorise({ address, sender }),
			}),
			log,
			onChange: (service) => gena?.changed(service),
		});
		ctx.cast.onStatus((status) => renderer?.setStatus(status));
		ctx.cast.onSkip(() => renderer?.advance());
		server = createRendererServer({
			uuid,
			friendlyName: () => friendlyName,
			renderer,
			gena,
			senderAllowed: allowed,
			log,
		});
		const listening = await new Promise<boolean>((resolve) => {
			server!.once("error", (e: NodeJS.ErrnoException) => {
				ctx.health(
					"down",
					e.code === "EADDRINUSE"
						? healthReason("portInUse", `Port ${settings.port} is in use`, {
								port: settings.port,
							})
						: healthReason(
								"cannotListen",
								`Cannot listen: ${e.code ?? e.message}`,
								{ detail: e.code ?? e.message },
							),
				);
				resolve(false);
			});
			server!.listen(settings.port, "0.0.0.0", () => resolve(true));
		});
		if (!listening) return;
		if (deps.noSsdp) {
			ctx.health("ok");
			return;
		}
		ssdp = new Ssdp({
			uuid,
			port: settings.port,
			maxAge: settings.maxAge,
			interfaces: local,
			senderAllowed: allowed,
			log,
		});
		const report = (failed: string[]) => {
			if (!local().length)
				ctx.health(
					"degraded",
					healthReason("noNetwork", "Not discoverable: no private network yet"),
				);
			else if (failed.length)
				ctx.health(
					"degraded",
					healthReason(
						"notDiscoverable",
						`Not discoverable on ${failed.join(", ")}`,
						{ interfaces: failed.join(", ") },
					),
				);
			else ctx.health("ok");
		};
		report(await ssdp.start());
		// The network may come up after the hub: retry each minute while degraded.
		retry = setInterval(() => {
			if (!local().length) return;
			ssdp?.stop();
			void ssdp?.start().then(report);
		}, 60_000);
	}

	return {
		pluginId: PLUGIN_ID,
		version: VERSION,
		provides: [],
		kinds: ["cast-target"],
		castDeviceId: (dataDir) => `uuid:${deviceUuid(dataDir)}`,
		start,
		media: (request) => renderer?.media(request) ?? Promise.resolve(null),
		async stop() {
			if (retry) clearInterval(retry);
			ssdp?.stop();
			gena?.stop();
			await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
		},
		async probe({ settings }): Promise<ProbeResult> {
			try {
				parseSettings(settings);
			} catch (error) {
				return {
					ok: false,
					code: "invalid",
					message: (error as Error).message,
				};
			}
			return {
				ok: true,
				message:
					"The DLNA renderer has no service to connect to; the settings are valid",
			};
		},
	};
}
