/**
 * Runs and supervises the admin server (ADR-031 decisions 1, 3 and 11) from the main process:
 *
 * - Off until an initial password exists or one has been set, and while `admin.enabled` is false.
 * - Loads the TLS pair (self-signed from `/etc/skyhold/admin-tls/`, the administrator's own, or
 *   none with `tls: "off"`) and its fingerprint.
 * - Starts the server in a utility process, connects it to the admin host, and restarts it with
 *   backoff (1 s doubling to 60 s); after 5 failures in 10 minutes it stays `failing` until the
 *   configuration changes.
 * - Reports its state only to `settings.adminRemote` (the buried panel page) and the admin GUI,
 *   never to the health checklist (R11).
 */
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import type { AdminRemoteState, Logger } from "@skyhold/core";
import { SELF_SIGNED_DIR, type AdminSettings } from "./config";
import type { AdminHost } from "./host";
import type { HostToServer, ServerToHost } from "./protocol";

/** One running server process, as the launcher gives it. */
export interface ServerProcess {
	post(message: HostToServer): void;
	onMessage(listener: (message: ServerToHost) => void): void;
	onExit(listener: (code: number | null) => void): void;
	kill(): void;
}

export interface AdminRemoteOptions {
	host: AdminHost;
	settings: () => AdminSettings;
	launch: () => ServerProcess;
	staticRoot: string;
	log: Logger;
	report: (state: AdminRemoteState) => void;
	env?: NodeJS.ProcessEnv;
	/** Schedulers, replaceable in tests. */
	setTimeout?: (fn: () => void, ms: number) => unknown;
	clearTimeout?: (handle: unknown) => void;
	now?: () => number;
}

const BACKOFF_MIN = 1_000;
const BACKOFF_MAX = 60_000;
const BREAKER_FAILURES = 5;
const BREAKER_WINDOW = 10 * 60_000;
const BRIDGE =
	/^(docker|br-|veth|virbr|cni|flannel|podman|lxc|lxd|vnet|tap|lo)/;

export function loadTls(
	settings: AdminSettings,
	env: NodeJS.ProcessEnv = process.env,
): { cert: string; key: string; fingerprint: string } | null {
	if (settings.tls === "off") return null;
	const dir = env.SKYHOLD_ADMIN_TLS_DIR ?? SELF_SIGNED_DIR;
	const files =
		settings.tls === "self-signed"
			? { certFile: join(dir, "cert.pem"), keyFile: join(dir, "key.pem") }
			: settings.tls;
	const cert = readFileSync(files.certFile, "utf8");
	const key = readFileSync(files.keyFile, "utf8");
	return { cert, key, fingerprint: new X509Certificate(cert).fingerprint256 };
}

/** Addresses to show for opening the remote. */
export function remoteUrls(settings: AdminSettings): string[] {
	if (settings.proxy) return [settings.proxy.publicOrigin];
	const scheme = settings.tls === "off" ? "http" : "https";
	const port = settings.port;
	const out = [`${scheme}://${hostname()}.local:${port}`];
	for (const [name, infos] of Object.entries(networkInterfaces())) {
		if (BRIDGE.test(name)) continue;
		for (const i of infos ?? [])
			if (!i.internal && i.family === "IPv4")
				out.push(`${scheme}://${i.address}:${port}`);
	}
	return out;
}

export class AdminRemote {
	private proc: ServerProcess | null = null;
	private generation = 0;
	private failures: number[] = [];
	private retryTimer: unknown = null;
	private state: AdminRemoteState = {
		state: "off",
		reason: "not-started",
		urls: [],
	};
	private readonly watches = new Map<number, { stop(): void }>();
	private readonly setT: NonNullable<AdminRemoteOptions["setTimeout"]>;
	private readonly clearT: NonNullable<AdminRemoteOptions["clearTimeout"]>;
	private readonly now: () => number;

	constructor(private readonly o: AdminRemoteOptions) {
		this.setT = o.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
		this.clearT = o.clearTimeout ?? ((h) => clearTimeout(h as NodeJS.Timeout));
		this.now = o.now ?? Date.now;
	}

	current(): AdminRemoteState {
		return this.state;
	}

	start(): void {
		this.failures = [];
		this.launch();
	}

	/** Apply changed settings: stop, then start again. */
	restart(): void {
		this.stop();
		this.o.host.settingsChanged();
		this.start();
	}

	stop(): void {
		this.generation++;
		this.clearT(this.retryTimer);
		this.retryTimer = null;
		for (const w of this.watches.values()) w.stop();
		this.watches.clear();
		this.proc?.kill();
		this.proc = null;
	}

	private set(state: AdminRemoteState): void {
		this.state = state;
		this.o.report(state);
	}

	private launch(): void {
		const settings = this.o.settings();
		const off = this.o.host.offReason();
		if (off) {
			this.set({ state: "off", reason: off, urls: [] });
			this.o.log.info("Admin remote is off", { reason: off });
			return;
		}
		let tls: ReturnType<typeof loadTls>;
		try {
			tls = loadTls(settings, this.o.env);
		} catch (error) {
			this.set({ state: "failing", reason: "certificate", urls: [] });
			this.o.log.error("Admin remote certificate could not be read", {
				error: (error as Error).message,
			});
			return;
		}
		const generation = ++this.generation;
		const proc = this.o.launch();
		this.proc = proc;
		proc.onMessage((m) => {
			if (generation !== this.generation) return;
			void this.receive(proc, m, settings, tls?.fingerprint);
		});
		proc.onExit((code) => {
			if (generation !== this.generation) return;
			this.proc = null;
			for (const w of this.watches.values()) w.stop();
			this.watches.clear();
			this.failed("crashed", `exited with ${code}`);
		});
		proc.post({
			type: "init",
			init: {
				settings,
				tls: tls ? { cert: tls.cert, key: tls.key } : null,
				staticRoot: this.o.staticRoot,
			},
		});
	}

	private failed(reason: string, detail: string): void {
		const at = this.now();
		this.failures = [
			...this.failures.filter((t) => at - t < BREAKER_WINDOW),
			at,
		];
		this.o.log.warn("Admin remote server stopped", { reason, detail });
		if (this.failures.length >= BREAKER_FAILURES) {
			this.set({ state: "failing", reason, urls: [] });
			return;
		}
		this.set({ state: "failing", reason, urls: [] });
		const delay = Math.min(
			BACKOFF_MAX,
			BACKOFF_MIN * 2 ** (this.failures.length - 1),
		);
		this.retryTimer = this.setT(() => {
			this.retryTimer = null;
			this.launch();
		}, delay);
	}

	private async receive(
		proc: ServerProcess,
		m: ServerToHost,
		settings: AdminSettings,
		fingerprint: string | undefined,
	): Promise<void> {
		switch (m.type) {
			case "listening":
				this.failures = [];
				this.set({
					state: "on",
					urls: remoteUrls(settings),
					...(fingerprint ? { fingerprint } : {}),
				});
				this.o.log.info("Admin remote listening", { port: m.port });
				return;
			case "failed":
				// The process exits after this; its exit schedules the retry.
				this.o.log.warn("Admin remote could not start", { code: m.code });
				if (m.code === "EADDRINUSE") {
					this.generation++;
					this.proc = null;
					proc.kill();
					this.failed("port-unavailable", m.message);
				}
				return;
			case "request":
				proc.post({
					type: "response",
					id: m.id,
					response: await this.o.host.handle(m.ctx, m.request),
				});
				return;
			case "watch": {
				const w = this.o.host.watch(
					m.ctx,
					m.topics,
					(topic, data) => proc.post({ type: "update", id: m.id, topic, data }),
					() => {
						this.watches.delete(m.id);
						proc.post({ type: "end", id: m.id });
					},
				);
				if ("stop" in w) {
					this.watches.set(m.id, w);
					proc.post({ type: "response", id: m.id, response: { ok: true } });
				} else proc.post({ type: "response", id: m.id, response: w });
				return;
			}
			case "unwatch":
				this.watches.get(m.id)?.stop();
				this.watches.delete(m.id);
				return;
		}
	}
}
