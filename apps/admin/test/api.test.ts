import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ApiError,
	auth,
	changePassword,
	download,
	events,
	login,
	logout,
	op,
	reauth,
	session,
	uploadBackup,
} from "../src/api";

type Call = { url: string; init?: RequestInit };
let calls: Call[];
let answers: Array<() => Response>;

const json = (
	body: unknown,
	status = 200,
	headers: Record<string, string> = {},
) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});

beforeEach(() => {
	calls = [];
	answers = [];
	auth.reauth = null;
	auth.signedOut = false;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			const next = answers.shift();
			if (!next) throw new Error(`No answer for ${url}`);
			return next();
		}),
	);
});
afterEach(() => vi.unstubAllGlobals());

describe("admin API from the browser", () => {
	it("posts operations as JSON with the admin header, and returns their result", async () => {
		answers.push(() => json({ result: { ok: 1 } }));
		expect(await op("health.read")).toEqual({ ok: 1 });
		expect(calls[0]!.url).toBe("/api/op/health.read");
		expect(calls[0]!.init).toMatchObject({
			method: "POST",
			credentials: "same-origin",
			body: "{}",
		});
		expect(
			(calls[0]!.init!.headers as Record<string, string>)["X-Skyhold-Admin"],
		).toBe("1");
	});

	it("sends sign-in, sign-out, password and re-auth requests to their own paths", async () => {
		for (let i = 0; i < 4; i++) answers.push(() => json({ result: null }));
		await login("admin", "pw");
		await logout();
		await changePassword("a", "b");
		await reauth("pw");
		expect(calls.map((c) => [c.url, c.init!.body])).toEqual([
			["/api/login", '{"username":"admin","password":"pw"}'],
			["/api/logout", "{}"],
			["/api/password", '{"current":"a","next":"b"}'],
			["/api/reauth", '{"password":"pw"}'],
		]);
	});

	it("reads the session with a GET", async () => {
		answers.push(() => json({ result: { signedIn: true } }));
		expect(await session()).toEqual({ signedIn: true });
		expect(calls[0]!.init).toEqual({ credentials: "same-origin" });
	});

	it("throws the hub's error, with its problems and retry time", async () => {
		answers.push(() =>
			json(
				{
					error: {
						code: "invalid",
						message: "Bad config",
						details: { problems: ["x"] },
						retryAfterMs: 5,
					},
				},
				400,
			),
		);
		const error = (await op("health.read").catch((e) => e)) as ApiError;
		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			status: 400,
			code: "invalid",
			message: "Bad config",
			details: { problems: ["x"] },
			retryAfterMs: 5,
		});
	});

	it("names an HTTP failure without a body, and notes a lapsed session", async () => {
		answers.push(
			() =>
				new Response("not json", { status: 502, statusText: "Bad Gateway" }),
		);
		await expect(op("health.read")).rejects.toMatchObject({
			code: "http",
			message: "Bad Gateway",
		});
		expect(auth.signedOut).toBe(false);
		answers.push(() =>
			json({ error: { code: "not-signed-in", message: "Sign in" } }, 401),
		);
		await expect(op("health.read")).rejects.toThrow("Sign in");
		expect(auth.signedOut).toBe(true);
	});

	it("asks for the password when re-auth is needed, then retries once", async () => {
		answers.push(
			() => json({ error: { code: "reauth-required", message: "Again" } }, 403),
			() => json({ result: "done" }),
		);
		const result = op("pin.remove");
		await vi.waitFor(() => expect(auth.reauth).not.toBeNull());
		auth.reauth!.resolve(true);
		expect(await result).toBe("done");
		expect(auth.reauth).toBeNull();
		expect(calls).toHaveLength(2);
	});

	it("gives up when the password dialog is cancelled", async () => {
		answers.push(() =>
			json({ error: { code: "reauth-required", message: "Again" } }, 403),
		);
		const result = op("pin.remove");
		await vi.waitFor(() => expect(auth.reauth).not.toBeNull());
		auth.reauth!.resolve(false);
		await expect(result).rejects.toThrow("Again");
		expect(calls).toHaveLength(1);
	});

	it("passes other failures straight through", async () => {
		vi.mocked(fetch).mockRejectedValueOnce(new TypeError("offline"));
		await expect(op("health.read")).rejects.toThrow("offline");
		expect(auth.reauth).toBeNull();
	});

	it("downloads a file under the name the hub gives", async () => {
		const clicked: string[] = [];
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
			this: HTMLAnchorElement,
		) {
			clicked.push(this.download);
		});
		URL.createObjectURL = vi.fn(() => "blob:x");
		URL.revokeObjectURL = vi.fn();
		answers.push(
			() =>
				new Response("data", {
					headers: {
						"content-disposition": 'attachment; filename="b.skybackup"',
					},
				}),
			() => new Response("data"),
		);
		await download("/api/download/backup", { passphrase: "p" });
		await download("/api/download/diagnostics");
		expect(calls[0]!.init).toMatchObject({ method: "POST" });
		expect(calls[1]!.init).toEqual({ credentials: "same-origin" });
		expect(clicked).toEqual(["b.skybackup", "download"]);
	});

	it("shows a failed download's error rather than saving it", async () => {
		answers.push(() =>
			json({ error: { code: "busy", message: "Try later" } }, 409),
		);
		await expect(download("/api/download/diagnostics")).rejects.toThrow(
			"Try later",
		);
	});

	it("uploads a backup as raw bytes", async () => {
		answers.push(() => json({ result: { uploadId: "u" } }));
		expect(await uploadBackup(new Blob(["x"]))).toEqual({ uploadId: "u" });
		expect(calls[0]!.url).toBe("/api/upload/backup");
		expect(
			(calls[0]!.init!.headers as Record<string, string>)["Content-Type"],
		).toBe("application/octet-stream");
	});

	it("follows the event stream for the topics asked, and stops", () => {
		const sources: Array<{
			url: string;
			listeners: Record<string, (e: { data: string }) => void>;
			close: ReturnType<typeof vi.fn>;
		}> = [];
		vi.stubGlobal(
			"EventSource",
			class {
				listeners: Record<string, (e: { data: string }) => void> = {};
				close = vi.fn();
				constructor(public url: string) {
					sources.push(this);
				}
				addEventListener(name: string, fn: (e: { data: string }) => void) {
					this.listeners[name] = fn;
				}
			},
		);
		const health = vi.fn();
		const stop = events({ health, logs: () => {} } as never);
		expect(sources[0]!.url).toBe("/api/events?watch=health,logs");
		sources[0]!.listeners.health!({ data: '{"overall":"ok"}' });
		expect(health).toHaveBeenCalledWith({ overall: "ok" });
		stop();
		expect(sources[0]!.close).toHaveBeenCalled();
	});
});
