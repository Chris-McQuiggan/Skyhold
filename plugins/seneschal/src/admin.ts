/**
 * What the admin remote asks for on the plugin's page, each time of a short-lived copy of the plugin
 * (ADR-031): whether these settings connect, and which people Seneschal knows. The panel itself may be
 * connected meanwhile, and only one can be with a pairing.
 */
import {
	invalidSettings,
	JSON_RPC_ERRORS,
	type LookupParams,
	type LookupResult,
	type ProbeParams,
	type ProbeResult,
} from "@skyhold/sdk";
import { SecureSocketError } from "@skyhold/sdk/secure-socket";
import { problemOf } from "./connection";
import { parseSettings, type Settings } from "./settings";
import {
	fetchFrom,
	helloFrom,
	openSurface,
	PEOPLE_PATH,
	REFUSED,
	SurfaceError,
	type Named,
	type Welcome,
} from "./surface";
import { forAdmin, reason } from "./text";

/** Why it cannot be asked for, or did not come. */
type Failure = Extract<LookupResult, { ok: false }>;

/** The pairing to ask with, or what is wrong with it. */
function pairingIn({
	settings: raw,
	credentials: { token },
}: Pick<ProbeParams, "settings" | "credentials">):
	{ settings: Settings; token: string } | { wrong: string } {
	if (!raw.url || !token) return { wrong: reason("notPaired").text };
	try {
		return { settings: parseSettings(raw), token };
	} catch (error) {
		return { wrong: (error as Error).message };
	}
}

function failure(error: unknown): Failure {
	const { code, why } = problemOf(error);
	return {
		ok: false,
		code,
		message:
			code === "timeout" || code === "unreachable" ? forAdmin(code) : why.text,
	};
}

/** Test connection: connect with unsaved settings, say hello, and leave. */
export async function probe(params: ProbeParams): Promise<ProbeResult> {
	const pairing = pairingIn(params);
	if ("wrong" in pairing) return invalidSettings(pairing.wrong);
	try {
		const surface = await openSurface({
			...pairing,
			hello: helloFrom(params.hubId ?? ""),
		});
		surface.close();
		return { ok: true, message: describe(surface.welcome) };
	} catch (error) {
		return error instanceof SurfaceError && error.code === REFUSED.connected
			? { ok: true, message: forAdmin("inUse") }
			: failure(error);
	}
}

/** Seneschal's version, and where it has this panel. */
function describe({ core, place }: Welcome): string {
	const area = place?.area?.name;
	const satellite = place?.satellite?.name;
	return [
		forAdmin("connected", { version: core }),
		...(area ? [forAdmin("room", { area })] : []),
		...(satellite ? [forAdmin("satellite", { satellite })] : []),
		...(area || satellite ? [] : [forAdmin("noPlace")]),
	].join(" ");
}

/** The people to choose from, for whose each app is. */
export async function lookup(params: LookupParams): Promise<LookupResult> {
	const pairing = pairingIn(params);
	if (params.kind !== "people" || "wrong" in pairing)
		return {
			ok: false,
			code: "invalid",
			message:
				"wrong" in pairing
					? pairing.wrong
					: `No choices of kind ${params.kind}`,
		};
	try {
		const people = await peopleOf(pairing.settings, pairing.token);
		return {
			ok: true,
			items: people.map(({ id, name }) => ({ id, name })),
			...(people.length ? {} : { notice: forAdmin("nobody") }),
		};
	} catch (error) {
		return error instanceof SecureSocketError && error.status === 403
			? { ok: true, items: [], notice: forAdmin("notTold") }
			: failure(error);
	}
}

/** The people Seneschal knows. It refuses with status 403 where this panel is not told. */
export const peopleOf = async (settings: Settings, token: string) =>
	peopleIn(await fetchFrom(settings, token, PEOPLE_PATH));

function peopleIn(body: Buffer): Named[] {
	try {
		const { people } = JSON.parse(body.toString()) as { people: Named[] };
		if (Array.isArray(people)) return people;
	} catch {
		// Not JSON: something else than Seneschal has answered.
	}
	throw new SurfaceError(JSON_RPC_ERRORS.internal, "no list of people");
}
