import { afterEach, describe, expect, it, vi } from "vitest";
import { createMusicAssistantPlugin } from "../src/plugin";
import { BASE, fakeMa, TOKEN } from "./fake-ma";

const probe = (
	deps: Parameters<typeof createMusicAssistantPlugin>[0],
	settings: Record<string, unknown> = { url: BASE },
	credentials: Record<string, string> = { token: TOKEN },
) =>
	createMusicAssistantPlugin(deps).probe!({ settings, credentials } as never);

afterEach(() => vi.useRealTimers());

describe("Music Assistant connection test", () => {
	it("connects, authenticates and closes", async () => {
		const fake = fakeMa();
		expect(await probe({ socket: fake.socket })).toEqual({ ok: true });
		expect(fake.urls[0]).toMatch(/^ws:\/\/music\.test:8095\/ws$/);
	});

	it("checks the settings and token first", async () => {
		const fake = fakeMa();
		expect(await probe({ socket: fake.socket }, { url: "nope" })).toMatchObject(
			{
				ok: false,
			},
		);
		expect(
			await probe({ socket: fake.socket }, { url: BASE }, {}),
		).toMatchObject({
			ok: false,
			message: expect.stringContaining("No access token"),
		});
		expect(fake.urls).toHaveLength(0);
	});

	it("names a rejected token and a server too old", async () => {
		expect(
			await probe(
				{ socket: fakeMa().socket },
				{ url: BASE },
				{ token: "wrong" },
			),
		).toEqual({
			ok: false,
			code: "auth",
			message: "Music Assistant rejected the access token",
		});
		const old = fakeMa();
		old.schema = 20;
		expect(await probe({ socket: old.socket })).toMatchObject({
			ok: false,
			code: "invalid",
		});
	});

	it("says when the server cannot be reached, or does not answer", async () => {
		const unreachable = (() => {
			const s = {
				onopen: null,
				onmessage: null,
				onclose: null as null | (() => void),
				onerror: null as null | ((e: unknown) => void),
				send: () => {},
				close: () => {},
			};
			queueMicrotask(() => {
				s.onerror?.(new Error("ECONNREFUSED"));
				s.onclose?.();
			});
			return s;
		}) as never;
		expect(await probe({ socket: unreachable })).toEqual({
			ok: false,
			code: "unreachable",
			message: "Music Assistant could not be reached",
		});
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const silent = (() => ({
			onopen: null,
			onmessage: null,
			onclose: null,
			onerror: null,
			send: () => {},
			close: () => {},
		})) as never;
		const result = probe({ socket: silent });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await result).toEqual({
			ok: false,
			code: "timeout",
			message: "Music Assistant did not answer in time",
		});
	});
});
