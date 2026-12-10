/** Instance settings (DLNA plugin document "Configuration"). No credentials. */
import type { CastVideoMode } from "@skyhold/sdk";
import { parseCidr4, type Cidr4 } from "./access";

export interface DlnaSettings {
	name?: string;
	interfaces?: string[];
	port: number;
	extraSubnets: Cidr4[];
	onlyAddresses: Cidr4[];
	maxAge: number;
	/** Ask on the hub before a new device plays (D1). Off by default. */
	askNewSenders: boolean;
	/** Where videos and pictures play (D2). */
	videoCasts: CastVideoMode;
}

export function parseSettings(raw: Record<string, unknown>): DlnaSettings {
	const list = (v: unknown, what: string): Cidr4[] => {
		if (v === undefined) return [];
		if (!Array.isArray(v)) throw new Error(`${what} must be a list`);
		return v.map((x) => {
			const c = typeof x === "string" ? parseCidr4(x) : null;
			if (!c)
				throw new Error(
					`${what}: "${String(x).slice(0, 40)}" is not an IPv4 address or range`,
				);
			return c;
		});
	};
	const port = raw.port === undefined ? 49494 : Number(raw.port);
	if (!Number.isInteger(port) || port < 1024 || port > 65535)
		throw new Error("port must be 1024-65535");
	const maxAge =
		raw.announceSeconds === undefined ? 1800 : Number(raw.announceSeconds);
	if (!Number.isInteger(maxAge) || maxAge < 60 || maxAge > 86_400)
		throw new Error("announceSeconds must be 60-86400");
	const videoCasts = raw.videoCasts ?? "open";
	if (videoCasts !== "open" && videoCasts !== "ask" && videoCasts !== "sound")
		throw new Error("videoCasts must be open, ask or sound");
	const out: DlnaSettings = {
		askNewSenders: raw.askNewSenders === true,
		videoCasts,
		port,
		maxAge,
		extraSubnets: list(raw.senderSubnets, "senderSubnets"),
		onlyAddresses: list(raw.onlyAddresses, "onlyAddresses"),
	};
	if (typeof raw.name === "string" && raw.name.trim())
		out.name = raw.name.trim().slice(0, 64);
	if (Array.isArray(raw.interfaces))
		out.interfaces = raw.interfaces.filter(
			(x): x is string => typeof x === "string",
		);
	return out;
}
