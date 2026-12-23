/**
 * Memory supervision for plugin instances (ADR-035 item 6, ADR-012). Each plugin's manifest
 * declares `memory`, like a container's resources: `limitMb`, and optionally `warnMb` below it;
 * without one the warning is at a share of the limit (`pluginMemoryWarnPercent`, default 80). An
 * administrator may override either figure for an instance in config.jsonc.
 *
 * The shell samples each instance's process (`app.getAppMetrics()`, its working set) every
 * `SAMPLE_MS`. Above the warning it logs and reports the instance under Settings › Status until it
 * falls back below 90% of it; above the limit for two samples running it restarts the instance
 * through the plugin host's backoff and circuit breaker. Each hour it logs every instance's peak,
 * the figures to set limits from.
 */
import {
	message,
	type HealthMessage,
	type ManifestResult,
} from "@skyhold/core";
import { HOST_DEFAULTS } from "./config-defaults";

export const SAMPLE_MS = 15_000;
const PEAKS_MS = 60 * 60_000;
/** Samples above the limit in a row before a restart, so one spike does not restart it. */
const OVER_SAMPLES = 2;

export interface MemoryLimits {
	warnMb: number;
	limitMb: number;
}

/** An instance's limits from its manifest, the administrator's override and the hub's share. */
export function memoryLimits(
	declared: { limitMb: number; warnMb?: number } | undefined,
	override: { limitMb?: number; warnMb?: number } | undefined,
	warnPercent: number = HOST_DEFAULTS.pluginMemoryWarnPercent,
): MemoryLimits | null {
	const limitMb = override?.limitMb ?? declared?.limitMb;
	if (!limitMb) return null;
	const warn = override?.warnMb ?? declared?.warnMb;
	return {
		limitMb,
		warnMb:
			warn !== undefined && warn < limitMb
				? warn
				: Math.round((limitMb * warnPercent) / 100),
	};
}

/** The limits for each configured instance, as config.jsonc and the manifests give them now. */
export function limitsFor(
	config: {
		pluginMemoryWarnPercent?: number;
		plugins?: Array<{
			instanceId: string;
			plugin: string;
			memory?: { limitMb?: number; warnMb?: number };
		}>;
	},
	manifests: Record<string, ManifestResult>,
	instanceId: string,
): MemoryLimits | null {
	const p = config.plugins?.find((x) => x.instanceId === instanceId);
	if (!p) return null;
	const m = manifests[p.plugin];
	return memoryLimits(
		m?.ok ? m.manifest.memory : undefined,
		p.memory,
		config.pluginMemoryWarnPercent,
	);
}

export interface MemoryWatchDeps {
	/** Each running instance's memory now, in MB. */
	sample(): Array<{ instanceId: string; mb: number }>;
	limits(instanceId: string): MemoryLimits | null;
	/** Shows a warning for the instance, or clears it with `null`. */
	warn(instanceId: string, message: HealthMessage | null): void;
	restart(instanceId: string, reason: HealthMessage): void;
	log(
		level: "info" | "warn",
		message: string,
		data: Record<string, unknown>,
	): void;
	now(): number;
}

export class MemoryWatch {
	private readonly warned = new Set<string>();
	private readonly over = new Map<string, number>();
	private peaks = new Map<string, number>();
	private peaksSince: number;

	constructor(private readonly d: MemoryWatchDeps) {
		this.peaksSince = d.now();
	}

	tick(): void {
		const seen = new Set<string>();
		for (const { instanceId: id, mb } of this.d.sample()) {
			seen.add(id);
			this.peaks.set(id, Math.max(this.peaks.get(id) ?? 0, mb));
			const limits = this.d.limits(id);
			if (!limits) continue;
			const rounded = Math.round(mb);
			if (mb > limits.limitMb) {
				const count = (this.over.get(id) ?? 0) + 1;
				this.over.set(id, count);
				if (count >= OVER_SAMPLES) {
					this.over.delete(id);
					const reason = message("problems.plugin.overMemory", {
						used: rounded,
						limit: limits.limitMb,
					});
					this.d.log("warn", "Plugin instance over its memory limit", {
						instanceId: id,
						mb: rounded,
						limitMb: limits.limitMb,
					});
					this.d.restart(id, reason);
				}
			} else this.over.delete(id);
			if (mb > limits.warnMb) {
				if (!this.warned.has(id))
					this.d.log("warn", "Plugin instance uses a lot of memory", {
						instanceId: id,
						mb: rounded,
						warnMb: limits.warnMb,
						limitMb: limits.limitMb,
					});
				this.warned.add(id);
				this.d.warn(
					id,
					message("problems.plugin.memoryWarning", {
						used: rounded,
						limit: limits.limitMb,
					}),
				);
			} else if (this.warned.has(id) && mb < limits.warnMb * 0.9) {
				this.warned.delete(id);
				this.d.warn(id, null);
			}
		}
		// A stopped or removed instance's warning goes with it.
		for (const id of [...this.warned])
			if (!seen.has(id)) {
				this.warned.delete(id);
				this.d.warn(id, null);
			}
		for (const id of [...this.over.keys()])
			if (!seen.has(id)) this.over.delete(id);
		if (this.d.now() - this.peaksSince >= PEAKS_MS) {
			if (this.peaks.size)
				this.d.log("info", "Plugin memory peaks this hour (MB)", {
					peaks: Object.fromEntries(
						[...this.peaks].map(([id, mb]) => [id, Math.round(mb)]),
					),
				});
			this.peaks = new Map();
			this.peaksSince = this.d.now();
		}
	}
}
