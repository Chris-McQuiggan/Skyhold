/**
 * What a configuration save changes (admin remote design "Configuration"): the changed paths for
 * the audit log (never values), whether it needs re-auth (it changes `admin`, `mqtt` or a
 * plugin's grants), how it applies, and the lock-out guard.
 */
import type { HostConfig } from "../config";
import { adminSettings } from "./config";
import { allowed, isTrustedProxy, resolveAllowFrom, type Cidr } from "./net";

export interface ConfigChange {
	/** Changed paths, such as `mqtt.url` or `plugins.ha.settings.weather`. */
	paths: string[];
	admin: boolean;
	mqtt: boolean;
	grants: boolean;
	/** Plugin instances added, removed or changed. */
	instances: string[];
	/** Fields that apply only after Skyhold restarts. */
	restartFields: string[];
}

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function diffPaths(
	a: unknown,
	b: unknown,
	at: string,
	depth: number,
): string[] {
	if (same(a, b)) return [];
	const objects =
		a &&
		b &&
		typeof a === "object" &&
		typeof b === "object" &&
		!Array.isArray(a) &&
		!Array.isArray(b);
	if (!objects || depth === 0) return [at];
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	return [...keys].flatMap((k) =>
		diffPaths(
			(a as Record<string, unknown>)[k],
			(b as Record<string, unknown>)[k],
			at ? `${at}.${k}` : k,
			depth - 1,
		),
	);
}

export function diffConfig(prev: HostConfig, next: HostConfig): ConfigChange {
	const { plugins: pp = [], ...prevRest } = prev;
	const { plugins: np = [], ...nextRest } = next;
	const paths = diffPaths(prevRest, nextRest, "", 3);
	const byId = (list: NonNullable<HostConfig["plugins"]>) =>
		new Map(list.map((p) => [p.instanceId, p]));
	const before = byId(pp);
	const after = byId(np);
	const instances: string[] = [];
	let grants = false;
	for (const id of new Set([...before.keys(), ...after.keys()])) {
		const a = before.get(id);
		const b = after.get(id);
		if (same(a, b)) continue;
		instances.push(id);
		paths.push(...diffPaths(a, b, `plugins.${id}`, 2));
		if (!same(a?.grants ?? [], b?.grants ?? [])) grants = true;
	}
	if (
		!same(
			pp.map((p) => p.instanceId),
			np.map((p) => p.instanceId),
		)
	)
		paths.push("plugins (order)");
	const restartFields = paths.filter(
		(p) => p === "instanceId" || p.startsWith("credentials"),
	);
	return {
		paths: [...new Set(paths)],
		admin: paths.some((p) => p === "admin" || p.startsWith("admin.")),
		mqtt: paths.some((p) => p === "mqtt" || p.startsWith("mqtt.")),
		grants,
		instances,
		restartFields,
	};
}

export const needsReauth = (c: ConfigChange) => c.admin || c.mqtt || c.grants;

export interface Requester {
	/** The client address the rules apply to. */
	address: string;
	/** The TCP peer (the proxy, when there is one). */
	peer: string;
	viaProxy: boolean;
}

/**
 * Refuse an `admin` change that would shut out the browser making it (admin remote design
 * "Network access"). Returns the reason, or null.
 */
export function lockoutProblem(
	next: HostConfig,
	who: Requester,
	local?: () => Cidr[],
): string | null {
	const s = adminSettings(next.admin);
	if (!s.enabled)
		return "Turning the admin remote off from the remote would lock you out. Set admin.enabled in config.jsonc on the host instead";
	if (who.viaProxy) {
		if (!s.proxy || !isTrustedProxy(who.peer, s.proxy))
			return "This browser reaches the hub through a proxy that the new settings no longer trust";
	} else if (s.proxy?.only)
		return "With proxy.only, this browser could no longer connect directly. Connect through the proxy first";
	if (!allowed(who.address, resolveAllowFrom(s.allowFrom, local)))
		return `The new allowed ranges would exclude this browser (${who.address})`;
	return null;
}
