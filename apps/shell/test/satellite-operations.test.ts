import { describe, expect, it, vi } from "vitest";
import { CommandError } from "@skyhold/core";
import { AdminError } from "../src/admin/errors";
import type { OpContext } from "../src/admin/operations/common";
import { satelliteOperations } from "../src/admin/operations/satellite";
import type { AdminServices } from "../src/admin/services";
import { HelperCallError } from "../src/system/helper-client";

function setup(satellite: Record<string, unknown> | null = {}) {
	const s = {
		read: vi.fn(async () => ({ release: "2.2.1" })),
		check: vi.fn(async () => ({ release: "2.2.1" })),
		install: vi.fn(async () => ({ working: "installing" })),
		change: vi.fn(async () => ({})),
		key: vi.fn(async () => ({ key: "very-secret" })),
		remove: vi.fn(async () => ({ release: null })),
		...satellite,
	};
	const ops = satelliteOperations({
		services: (satellite ? { satellite: s } : {}) as unknown as AdminServices,
		internals: {} as never,
	});
	return { s, ops, ctx: {} as OpContext };
}
const refused = async (run: () => unknown) => {
	try {
		await run();
	} catch (error) {
		expect(error).toBeInstanceOf(AdminError);
		const { code, status, message } = error as AdminError;
		return { code, status, message };
	}
	throw new Error("It was not refused");
};

describe("the voice satellite on the admin remote (ADR-048)", () => {
	it("asks for the password for all but what is read and set", () => {
		const { ops } = setup();
		const asks = Object.entries(ops).flatMap(([name, op]) =>
			"reauth" in op && op.reauth ? [name] : [],
		);
		expect(asks).toEqual([
			"satellite.install",
			"satellite.key",
			"satellite.remove",
		]);
		const quiet = Object.entries(ops).flatMap(([name, op]) =>
			"audit" in op && op.audit === false ? [name] : [],
		);
		expect(quiet).toEqual(["satellite.read", "satellite.check"]);
	});

	it("installs a release under a name, and records which", async () => {
		const { s, ops, ctx } = setup();
		await ops["satellite.install"].run(
			{ release: "2.2.1", name: "Kitchen hub" },
			ctx,
		);
		expect(s.install).toHaveBeenCalledWith("2.2.1", "Kitchen hub");
		expect(ctx.detail).toBe("2.2.1");
		expect(
			await refused(() =>
				ops["satellite.install"].run({ release: "2.2.1", name: '"; x' }, ctx),
			),
		).toMatchObject({ code: "invalid-name", status: 400 });
	});

	it("never records the key", async () => {
		const { ops, ctx } = setup();
		expect(await ops["satellite.key"].run()).toEqual({
			key: "very-secret",
		});
		expect(JSON.stringify(ctx)).not.toContain("secret");
	});

	it("records what was changed, not to what", async () => {
		const { ops, ctx } = setup();
		await ops["satellite.update"].run({ volume: 40, echoCancel: false }, ctx);
		expect(ctx.detail).toBe("volume, echoCancel");
	});

	it("says why something cannot be done", async () => {
		const fails = (error: Error) => async () => {
			throw error;
		};
		const { ops, ctx } = setup({
			install: fails(new CommandError("alarm-ringing", "x")),
			read: fails(new HelperCallError("unavailable", "x")),
			key: fails(new HelperCallError("no-satellite-key", "x")),
			check: fails(new Error("GitHub answered 403")),
		});
		expect(
			await refused(() =>
				ops["satellite.install"].run({ release: "1.0.0" }, ctx),
			),
		).toMatchObject({
			code: "alarm-ringing",
			status: 409,
			message: "An alarm is ringing. Try again once it is over",
		});
		expect(await refused(() => ops["satellite.read"].run())).toMatchObject({
			status: 503,
		});
		expect(await refused(() => ops["satellite.key"].run())).toMatchObject({
			code: "no-satellite-key",
			status: 400,
		});
		expect(await refused(() => ops["satellite.check"].run())).toMatchObject({
			code: "check-failed",
		});
		const { ops: none } = setup(null);
		expect(await refused(() => none["satellite.read"].run())).toMatchObject({
			code: "not-available",
		});
	});
});
