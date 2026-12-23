/**
 * The `admin` section of config.jsonc (admin remote design "Configuration reference").
 */
import { message, type HealthMessage, type JsonSchema } from "@skyhold/core";
import type { AdminSection } from "../config-types";
import { allowFromProblems, parseCidr, type ProxySettings } from "./net";

export interface AdminSettings {
	enabled: boolean;
	port: number;
	allowFrom: string[];
	allowPublic: boolean;
	username: string;
	initialPasswordFromEnv: string;
	sessionIdleMinutes: number;
	tls: "self-signed" | "off" | { certFile: string; keyFile: string };
	proxy: ProxySettings | null;
	healthz: boolean;
}

export const ADMIN_DEFAULTS: AdminSettings = {
	enabled: true,
	port: 8443,
	allowFrom: ["local"],
	allowPublic: false,
	username: "admin",
	initialPasswordFromEnv: "SKYHOLD_ADMIN_PASSWORD",
	sessionIdleMinutes: 30,
	tls: "self-signed",
	proxy: null,
	healthz: false,
};

/** Where the package's maintainer script (or setup-x86-host.sh) puts the self-signed pair. */
export const SELF_SIGNED_DIR = "/etc/skyhold/admin-tls";

export const ADMIN_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	properties: {
		enabled: { type: "boolean" },
		port: { type: "integer", minimum: 1024, maximum: 65535 },
		allowFrom: {
			type: "array",
			minItems: 1,
			maxItems: 32,
			items: { type: "string", minLength: 1, maxLength: 64 },
		},
		allowPublic: { type: "boolean" },
		username: {
			type: "string",
			minLength: 1,
			maxLength: 64,
			pattern: "^[A-Za-z0-9._@-]+$",
		},
		initialPasswordFromEnv: {
			type: "string",
			pattern: "^[A-Z][A-Z0-9_]{0,63}$",
		},
		sessionIdleMinutes: { type: "integer", minimum: 5, maximum: 720 },
		tls: {
			anyOf: [
				{ type: "string", enum: ["self-signed", "off"] },
				{
					type: "object",
					additionalProperties: false,
					required: ["certFile", "keyFile"],
					properties: {
						certFile: { type: "string", minLength: 1, maxLength: 512 },
						keyFile: { type: "string", minLength: 1, maxLength: 512 },
					},
				},
			],
		},
		proxy: {
			anyOf: [
				{ type: "null" },
				{
					type: "object",
					additionalProperties: false,
					required: ["trusted", "publicOrigin"],
					properties: {
						trusted: {
							type: "array",
							minItems: 1,
							maxItems: 8,
							items: { type: "string", minLength: 1, maxLength: 64 },
						},
						publicOrigin: {
							type: "string",
							pattern: "^https://[^/?#]+$",
							maxLength: 256,
						},
						only: { type: "boolean" },
					},
				},
			],
		},
		healthz: { type: "boolean" },
	},
};

export function adminSettings(
	section: AdminSection | undefined,
): AdminSettings {
	const s = section ?? {};
	return {
		enabled: s.enabled ?? ADMIN_DEFAULTS.enabled,
		port: s.port ?? ADMIN_DEFAULTS.port,
		allowFrom: s.allowFrom ?? ADMIN_DEFAULTS.allowFrom,
		allowPublic: s.allowPublic ?? ADMIN_DEFAULTS.allowPublic,
		username: s.username ?? ADMIN_DEFAULTS.username,
		initialPasswordFromEnv:
			s.initialPasswordFromEnv ?? ADMIN_DEFAULTS.initialPasswordFromEnv,
		sessionIdleMinutes:
			s.sessionIdleMinutes ?? ADMIN_DEFAULTS.sessionIdleMinutes,
		tls: s.tls ?? ADMIN_DEFAULTS.tls,
		proxy: s.proxy
			? {
					trusted: s.proxy.trusted,
					publicOrigin: s.proxy.publicOrigin,
					only: s.proxy.only ?? true,
				}
			: null,
		healthz: s.healthz ?? ADMIN_DEFAULTS.healthz,
	};
}

/** Checks the schema cannot express: CIDR syntax, public ranges, proxy addresses. */
export function adminProblems(
	section: AdminSection | undefined,
): HealthMessage[] {
	const s = adminSettings(section);
	const field = (setting: string, why: HealthMessage) =>
		message("problems.config.field", { setting, why });
	const out = allowFromProblems(s.allowFrom, s.allowPublic).map((p) =>
		field("admin.allowFrom", p),
	);
	for (const entry of s.proxy?.trusted ?? [])
		if (!parseCidr(entry))
			out.push(
				field(
					"admin.proxy.trusted",
					message("problems.config.notAddress", { entry }),
				),
			);
	return out;
}

/** Whether the GUI must warn that passwords cross the network unencrypted. */
export function plainHttp(s: AdminSettings): "banner" | "note" | null {
	if (s.tls !== "off") return null;
	return s.proxy ? "note" : "banner";
}
