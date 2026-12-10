/**
 * Signing an instance in from the admin remote (D9, ADR-031): Quick Connect (a code
 * approved from a phone already signed in to Jellyfin) or a username and password used once. Only
 * the resulting user access token is kept, by the host, as a credential. Each step runs in a
 * short-lived process, so the Quick Connect secret travels as `state`, held by the host.
 *
 * The device id is the instance's own, so the token belongs to the device the hub later uses, and
 * it appears in Jellyfin's Devices list under the instance's device name.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { RestError, type SignInParams, type SignInResult } from "@skyhold/sdk";
import { jellyfinApi, supported, type JellyfinApi } from "./api";
import type { JUser } from "./mapping";
import { parseSettings, type Settings } from "./settings";

/** The instance's device id: its setting, else one kept in its data directory. */
export async function deviceIdFor(
	settings: Settings,
	dataDir: string,
): Promise<string> {
	if (settings.deviceId) return settings.deviceId;
	const path = `${dataDir}/device-id`;
	try {
		const id = (await readFile(path, "utf8")).trim();
		if (/^[A-Za-z0-9-]{8,64}$/.test(id)) return id;
	} catch {
		// first use
	}
	const id = randomUUID();
	await mkdir(dataDir, { recursive: true }).catch(() => {});
	await writeFile(path, id).catch(() => {});
	return id;
}

interface AuthResult {
	AccessToken?: string;
	User?: JUser;
}

/** Things in the user's policy that differ from the recommended setup (docs: Recommended setup). */
export function policyWarnings(
	user: JUser | undefined,
	presentation: Settings["presentation"],
): string[] {
	const p = user?.Policy;
	if (!p) return [];
	const out: string[] = [];
	if (p.IsAdministrator)
		out.push(
			"This Jellyfin user is an administrator: use a dedicated user that is not",
		);
	if (p.EnableContentDeletion || p.EnableContentDeletionFromFolders?.length)
		out.push("This user may delete media: turn off Allow Media Deletion From");
	if (p.EnableRemoteControlOfOtherUsers || p.EnableSharedDeviceControl)
		out.push(
			"This user may remote-control other users or shared devices: turn both off",
		);
	if (presentation === "kids") {
		if (p.EnableAllFolders !== false)
			out.push(
				"Every library is enabled for this child's user: choose only the children's libraries",
			);
		if (p.MaxParentalRating === undefined || p.MaxParentalRating === null)
			out.push("No maximum parental rating is set for this child's user");
		const blocked = new Set(p.BlockUnratedItems ?? []);
		if (!blocked.has("Movie") || !blocked.has("Series"))
			out.push(
				"Films and series without a rating are not blocked: turn on Block items with no or unrecognized rating information",
			);
		if (p.EnableLiveTvManagement)
			out.push("This child's user may manage recordings: turn it off");
	}
	return out;
}

const failed = (
	code: Extract<SignInResult, { status: "failed" }>["code"],
	message: string,
): SignInResult => ({ status: "failed", code, message });

function failure(error: unknown): SignInResult {
	if (error instanceof RestError)
		switch (error.kind) {
			case "auth":
				return failed("auth", "Jellyfin refused the sign-in");
			case "forbidden":
				return failed("refused", "Jellyfin does not allow that");
			case "timeout":
				return failed("timeout", "Jellyfin did not answer in time");
			case "network":
				return failed("unreachable", "Jellyfin could not be reached");
			case "not-found":
				return failed(
					"invalid",
					"Nothing answered at that address; check the URL",
				);
			default:
				return failed("error", error.message);
		}
	return failed("error", "Signing in failed");
}

export async function signIn(
	params: SignInParams,
	identity: { client: string; version: string },
	fetchImpl?: typeof fetch,
): Promise<SignInResult> {
	let settings: Settings;
	try {
		settings = parseSettings(params.settings);
	} catch (error) {
		return failed("invalid", (error as Error).message);
	}
	const deviceId = await deviceIdFor(settings, params.dataDir);
	const id = {
		client: identity.client,
		device: settings.deviceName,
		deviceId,
		version: identity.version,
	};
	const anon = jellyfinApi(settings.url, id, "", fetchImpl);
	const done = (r: AuthResult): SignInResult => {
		if (!r.AccessToken) return failed("error", "Jellyfin sent no token");
		return {
			status: "done",
			credentials: { accessToken: r.AccessToken },
			...(r.User?.Name ? { account: r.User.Name.slice(0, 100) } : {}),
			warnings: policyWarnings(r.User, settings.presentation),
		};
	};
	try {
		switch (params.action) {
			case "quick-connect": {
				const problem = await checkServer(anon);
				if (problem) return problem;
				const enabled = await anon.get<boolean>("/QuickConnect/Enabled");
				if (enabled === false)
					return failed(
						"refused",
						"Quick Connect is turned off in Jellyfin (Dashboard › General); sign in with a password instead",
					);
				let r: { Code?: string; Secret?: string };
				try {
					r = await anon.post("/QuickConnect/Initiate");
				} catch (error) {
					// 401: Quick Connect is not active on this server.
					if (error instanceof RestError && error.kind === "auth")
						return failed(
							"refused",
							"Quick Connect is turned off in Jellyfin; sign in with a password instead",
						);
					throw error;
				}
				if (!r.Code || !r.Secret)
					return failed("error", "Jellyfin did not start Quick Connect");
				return {
					status: "code",
					code: r.Code,
					state: r.Secret,
					expiresInSec: 600,
				};
			}
			case "poll": {
				let r: { Authenticated?: boolean };
				try {
					r = await anon.get("/QuickConnect/Connect", { secret: params.state });
				} catch (error) {
					if (
						error instanceof RestError &&
						(error.kind === "not-found" || error.kind === "auth")
					)
						return failed("expired", "The code has expired: start again");
					throw error;
				}
				if (!r.Authenticated) return { status: "pending" };
				return done(
					await anon.post<AuthResult>("/Users/AuthenticateWithQuickConnect", {
						Secret: params.state,
					}),
				);
			}
			case "password": {
				const problem = await checkServer(anon);
				if (problem) return problem;
				return done(
					await anon.post<AuthResult>("/Users/AuthenticateByName", {
						Username: params.username,
						Pw: params.password,
					}),
				);
			}
			case "sign-out": {
				const token = params.credentials.accessToken ?? "";
				if (token)
					await jellyfinApi(settings.url, id, token, fetchImpl)
						.send("/Sessions/Logout")
						.catch(() => {});
				return { status: "signed-out" };
			}
		}
	} catch (error) {
		return failure(error);
	}
	return failed("error", "Unknown sign-in step");
}

async function checkServer(api: JellyfinApi): Promise<SignInResult | null> {
	const info = await api.get<{ Version?: string }>("/System/Info/Public");
	return supported(info.Version)
		? null
		: failed(
				"not-supported",
				`Jellyfin ${info.Version ?? "(unknown version)"} is not supported; 12.4 or later is needed`,
			);
}
