import { RestError } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { authorization, jellyfinApi } from "../src/api";

const id = {
	client: "Skyhold",
	device: "Test",
	deviceId: "test-device",
	version: "1",
};

describe("the Jellyfin client", () => {
	it("names the device in the MediaBrowser header, keeping quotes out of its values", () => {
		expect(authorization({ ...id, device: 'Kitchen "hub"\n' }, "t")).toBe(
			'MediaBrowser Client="Skyhold", Device="Kitchen hub", DeviceId="test-device", Version="1", Token="t"',
		);
		expect(authorization(id)).not.toContain("Token=");
	});

	it("opens the socket on the same server, with the token and device as parameters", () => {
		const api = jellyfinApi("https://jf.test/media/", id, "t");
		const expected = "wss://jf.test/media/socket?ApiKey=t&deviceId=test-device";
		expect(api.socketUrl()).toBe(expected);
		expect(api.withTimeout(1000).socketUrl()).toBe(expected);
		expect(jellyfinApi("http://jf.test", id, "t").socketUrl()).toMatch(
			/^ws:\/\/jf\.test\/socket\?/,
		);
	});

	it("says Jellyfin is starting when it answers 503", async () => {
		const starting: typeof fetch = async () =>
			new Response("", { status: 503 });
		const error = await jellyfinApi("https://jf.test", id, "t", starting)
			.get("/System/Info")
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RestError);
		expect(error).toMatchObject({
			kind: "unavailable",
			message: "Jellyfin is starting",
		});
	});

	it("does not need an answer to a report", async () => {
		const noContent: typeof fetch = async () =>
			new Response(null, { status: 204 });
		const api = jellyfinApi("https://jf.test", id, "t", noContent);
		await expect(api.send("/Sessions/Playing", {})).resolves.toBeUndefined();
		await expect(api.post("/Items/x/PlaybackInfo", {})).rejects.toMatchObject({
			kind: "http",
		});
	});
});
