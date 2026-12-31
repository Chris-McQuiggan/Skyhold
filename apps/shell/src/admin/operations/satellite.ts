import { CommandError, type JsonSchema } from "@skyhold/core";
import { SATELLITE_NAME, SATELLITE_RELEASE } from "@skyhold/system/protocol";
import { HelperCallError } from "../../system/helper-client";
import type { SatelliteChange } from "../contract";
import { AdminError, api, notAvailable, passOn } from "../errors";
import type { AdminServices } from "../services";
import { NONE, obj, type OperationDeps, type OperationTable } from "./common";

/** The patterns are the helper's own, which checks them again. */
const RELEASE: JsonSchema = {
	type: "string",
	pattern: SATELLITE_RELEASE.source,
	maxLength: 20,
};
const NAME: JsonSchema = { type: "string", minLength: 1, maxLength: 40 };

/** The hub's own voice satellite (ADR-048). */
export function satelliteOperations({ services }: OperationDeps) {
	async function call<T>(
		fn: (s: NonNullable<AdminServices["satellite"]>) => Promise<T>,
	): Promise<T> {
		if (!services.satellite) throw notAvailable("satellite");
		try {
			return await fn(services.satellite);
		} catch (error) {
			if (error instanceof HelperCallError)
				throw passOn(
					error.code,
					error,
					error.code === "unavailable" || error.code === "timeout" ? 503 : 400,
				);
			if (error instanceof CommandError)
				throw new AdminError(
					error.code,
					api(`satellite.${error.code}`),
					error.code === "unknown-microphone" ? 400 : 409,
				);
			throw error;
		}
	}
	const named = (name: string | undefined) => {
		if (name !== undefined && !SATELLITE_NAME.test(name))
			throw new AdminError("invalid-name", api("satellite.invalid-name"));
	};
	return {
		"satellite.read": {
			args: NONE,
			audit: false,
			run: () => call((s) => s.read()),
		},
		"satellite.check": {
			args: NONE,
			audit: false,
			run: () =>
				call(async (s) => {
					try {
						return await s.check();
					} catch (error) {
						if (error instanceof HelperCallError) throw error;
						throw new AdminError(
							"check-failed",
							api("satellite.check-failed"),
							502,
						);
					}
				}),
		},
		"satellite.install": {
			args: obj({ release: RELEASE, name: NAME }, ["release"]),
			reauth: true,
			run: ({ release, name }: { release: string; name?: string }, ctx) => {
				ctx.detail = release;
				named(name);
				return call((s) => s.install(release, name));
			},
		},
		"satellite.update": {
			args: obj({
				name: NAME,
				microphone: { type: ["string", "null"], maxLength: 200 },
				echoCancel: { type: "boolean" },
				volume: { type: "integer", minimum: 0, maximum: 100 },
			}),
			run: (change: SatelliteChange, ctx) => {
				ctx.detail = Object.keys(change).join(", ");
				named(change.name);
				return call((s) => s.change(change));
			},
		},
		// The answer is a secret: it goes to whoever asked and nowhere else.
		"satellite.key": {
			args: NONE,
			reauth: true,
			run: () => call((s) => s.key()),
		},
		"satellite.remove": {
			args: NONE,
			reauth: true,
			run: () => call((s) => s.remove()),
		},
	} satisfies Partial<OperationTable>;
}
