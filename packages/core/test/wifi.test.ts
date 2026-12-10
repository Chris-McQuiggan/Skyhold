import { describe, expect, it } from "vitest";
import { makeCore, mqtt, ui } from "./helpers";

const home = { ssid: "Home Guest", security: "wpa", hidden: false } as const;

describe("guest Wi-Fi", () => {
	it("gives the password only to the UI, and keeps it out of state and logs", async () => {
		const core = makeCore();
		core.wifi.set(home, "correct horse");
		expect(core.state.get("settings.wifi")).toEqual(home);
		expect(await core.invoke("wifi.reveal", {}, ui)).toEqual({
			status: "ok",
			value: { password: "correct horse" },
		});
		expect(await core.invoke("wifi.reveal", {}, mqtt)).toMatchObject({
			status: "rejected",
			reason: "not-exposed",
		});
		expect(JSON.stringify(core.state.get("settings"))).not.toContain("horse");
		expect(JSON.stringify(core.logs.list())).not.toContain("horse");
		core.stop();
	});

	it("offers no network without the password it needs, or after it is removed", async () => {
		const core = makeCore();
		core.wifi.set(home);
		expect(core.state.get("settings.wifi")).toBeNull();
		core.wifi.set(home, "correct horse");
		core.wifi.set(null);
		expect(core.state.get("settings.wifi")).toBeNull();
		expect(await core.invoke("wifi.reveal", {}, ui)).toMatchObject({
			status: "failed",
			code: "not-set",
		});
		core.stop();
	});

	it("never gives out a leftover password for an open network", async () => {
		const core = makeCore();
		core.wifi.set({ ...home, security: "open" }, "left over");
		expect(await core.invoke("wifi.reveal", {}, ui)).toEqual({
			status: "ok",
			value: { password: null },
		});
		core.stop();
	});
});
