import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adminSettings } from "../src/admin/config";
import type { AdminSection } from "../src/config-types";
import { parseCidr } from "../src/admin/net";
import {
	createAdminServer,
	directLink,
	resolveStatic,
	type AdminServer,
} from "../src/admin/server";
import { harness, INITIAL, NEW_PASSWORD, type Harness } from "./admin-helpers";

let h: Harness;
let server: AdminServer | null = null;
let root: string;
afterEach(async () => {
	await server?.close();
	server = null;
	h?.cleanup();
	rmSync(root, { recursive: true, force: true });
});

async function start(
	admin: AdminSection = {},
	tls: { cert: string; key: string } | null = null,
	local = ["127.0.0.0/8", "::1/128"],
) {
	h = await harness();
	root = mkdtempSync(join(tmpdir(), "sky-admin-static-"));
	writeFileSync(
		join(root, "index.html"),
		"<!doctype html><title>Admin</title>",
	);
	mkdirSync(join(root, "assets"));
	writeFileSync(join(root, "assets", "app-abc.js"), "console.log(1)");
	writeFileSync(join(h.dir, "outside.txt"), "secret file");
	server = createAdminServer(
		{
			settings: { ...adminSettings({ ...admin }), port: 0 },
			tls,
			staticRoot: root,
		},
		directLink(h.host),
		{ localRanges: () => local.map((c) => parseCidr(c)!) },
	);
	const port = await server.listen();
	return `http://127.0.0.1:${port}`;
}

const json = (base: string, extra: Record<string, string> = {}) => ({
	"Content-Type": "application/json",
	Origin: base,
	"X-Skyhold-Admin": "1",
	...extra,
});

async function login(base: string, password = INITIAL) {
	const r = await fetch(`${base}/api/login`, {
		method: "POST",
		headers: json(base),
		body: JSON.stringify({ username: "admin", password }),
	});
	const cookie = r.headers.get("set-cookie") ?? "";
	return { r, cookie, session: cookie.split(";")[0]! };
}

describe("admin server", () => {
	it("serves the GUI for every route, assets confined to the build, with security headers", async () => {
		const base = await start();
		for (const path of ["/", "/login", "/account/password", "/config"]) {
			const r = await fetch(base + path);
			expect(r.status).toBe(200);
			expect(await r.text()).toContain("<title>Admin</title>");
			expect(r.headers.get("content-security-policy")).toBe(
				"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
			);
			expect(r.headers.get("x-content-type-options")).toBe("nosniff");
			expect(r.headers.get("referrer-policy")).toBe("no-referrer");
		}
		const asset = await fetch(`${base}/assets/app-abc.js`);
		expect(asset.headers.get("content-type")).toMatch(/javascript/);
		expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
		expect(resolveStatic(root, "/../outside.txt")).toBeNull();
		expect(resolveStatic(root, "/%2e%2e/%2e%2e/etc/passwd")).toBeNull();
		const escaped = await fetch(`${base}/assets/..%2f..%2foutside.txt`);
		expect(await escaped.text()).not.toContain("secret file");
	});

	it("redirects /.well-known/change-password", async () => {
		const base = await start();
		const r = await fetch(`${base}/.well-known/change-password`, {
			redirect: "manual",
		});
		expect(r.status).toBe(302);
		expect(r.headers.get("location")).toBe("/account/password");
	});

	it("refuses cross-site requests and requires JSON", async () => {
		const base = await start();
		const body = JSON.stringify({ username: "admin", password: INITIAL });
		const noHeader = await fetch(`${base}/api/login`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: base },
			body,
		});
		expect(noHeader.status).toBe(403);
		const otherOrigin = await fetch(`${base}/api/login`, {
			method: "POST",
			headers: json(base, { Origin: "https://evil.example" }),
			body,
		});
		expect(otherOrigin.status).toBe(403);
		const form = await fetch(`${base}/api/login`, {
			method: "POST",
			headers: json(base, {
				"Content-Type": "application/x-www-form-urlencoded",
			}),
			body: "username=admin",
		});
		expect(form.status).toBe(415);
	});

	it("signs in with a plain cookie over HTTP, forces the change, then runs operations", async () => {
		const base = await start();
		const { r, cookie, session } = await login(base);
		expect(r.status).toBe(200);
		expect(await r.json()).toEqual({ result: { mustChangePassword: true } });
		expect(cookie).toMatch(/^fh_admin=/);
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Strict");
		expect(cookie).not.toContain("Secure");
		const blocked = await fetch(`${base}/api/op/overview.read`, {
			method: "POST",
			headers: json(base, { Cookie: session }),
			body: "{}",
		});
		expect(blocked.status).toBe(403);
		expect((await blocked.json()).error.code).toBe("password-change-required");
		const changed = await fetch(`${base}/api/password`, {
			method: "POST",
			headers: json(base, { Cookie: session }),
			body: JSON.stringify({ current: INITIAL, next: NEW_PASSWORD }),
		});
		expect(changed.status).toBe(200);
		const ok = await fetch(`${base}/api/op/overview.read`, {
			method: "POST",
			headers: json(base, { Cookie: session }),
			body: "{}",
		});
		expect(ok.status).toBe(200);
		expect(ok.headers.get("cache-control")).toBe("no-store");
		const sess = await fetch(`${base}/api/session`, {
			headers: { Cookie: session },
		});
		expect((await sess.json()).result).toMatchObject({
			username: "admin",
			mustChangePassword: false,
		});
		const dl = await fetch(`${base}/api/download/logs?level=info`, {
			headers: { Cookie: session },
		});
		expect(dl.headers.get("content-disposition")).toMatch(/attachment/);
		const out = await fetch(`${base}/api/logout`, {
			method: "POST",
			headers: json(base, { Cookie: session }),
			body: "{}",
		});
		expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
	});

	it("answers 429 with Retry-After during backoff", async () => {
		const base = await start();
		for (let i = 0; i < 5; i++) await login(base, "wrong password!");
		const { r } = await login(base, "wrong password!");
		expect(r.status).toBe(429);
		expect(r.headers.get("retry-after")).toBe("30");
	});

	it("closes connections from addresses outside allowFrom", async () => {
		const base = await start({ allowFrom: ["10.0.0.0/8"] }, null, []);
		await expect(fetch(`${base}/login`)).rejects.toThrow();
	});

	it("serves /healthz only when enabled", async () => {
		let base = await start();
		expect((await fetch(`${base}/healthz`)).status).toBe(404);
		await server!.close();
		h.cleanup();
		base = await start({ healthz: true });
		const r = await fetch(`${base}/healthz`);
		expect(r.status).toBe(200);
		expect(await r.json()).toEqual({ status: "ok" });
	});

	it("follows the proxy rules", async () => {
		const proxy = {
			trusted: ["127.0.0.1"],
			publicOrigin: "https://hub.home.example",
		};
		const base = await start(
			{ proxy, allowFrom: ["192.168.0.0/16"] },
			null,
			[],
		);
		const viaProxy = (extra: Record<string, string>) =>
			fetch(`${base}/api/login`, {
				method: "POST",
				headers: json("https://hub.home.example", extra),
				body: JSON.stringify({ username: "admin", password: INITIAL }),
			});
		expect((await viaProxy({ "X-Forwarded-For": "192.168.1.5" })).status).toBe(
			400,
		);
		expect(
			(
				await viaProxy({
					"X-Forwarded-For": "203.0.113.5",
					"X-Forwarded-Proto": "https",
				})
			).status,
		).toBe(403);
		const ok = await viaProxy({
			"X-Forwarded-For": "203.0.113.5, 192.168.1.5",
			"X-Forwarded-Proto": "https",
		});
		expect(ok.status).toBe(200);
		const cookie = ok.headers.get("set-cookie")!;
		expect(cookie).toMatch(/^__Host-fh_admin=/);
		expect(cookie).toContain("Secure");
		// The Origin must be the public origin, not the Host header.
		const wrongOrigin = await fetch(`${base}/api/login`, {
			method: "POST",
			headers: json(base, {
				"X-Forwarded-For": "192.168.1.5",
				"X-Forwarded-Proto": "https",
			}),
			body: "{}",
		});
		expect(wrongOrigin.status).toBe(403);
		expect(h.host.audit.list()[0]).toMatchObject({ address: "192.168.1.5" });
	});

	it("streams events to a signed-in session", async () => {
		const base = await start();
		const { session } = await login(base);
		await fetch(`${base}/api/password`, {
			method: "POST",
			headers: json(base, { Cookie: session }),
			body: JSON.stringify({ current: INITIAL, next: NEW_PASSWORD }),
		});
		const denied = await fetch(`${base}/api/events?watch=logs`);
		expect(denied.status).toBe(401);
		const controller = new AbortController();
		const r = await fetch(`${base}/api/events?watch=health,logs`, {
			headers: { Cookie: session },
			signal: controller.signal,
		});
		expect(r.headers.get("content-type")).toMatch(/text\/event-stream/);
		expect(r.headers.get("x-accel-buffering")).toBe("no");
		const reader = r.body!.getReader();
		let text = "";
		while (!text.includes("event: health")) {
			const { value } = await reader.read();
			text += new TextDecoder().decode(value);
		}
		expect(text).toContain("event: health");
		controller.abort();
	});

	it("serves HTTPS with the Secure cookie", async () => {
		const dir = mkdtempSync(join(tmpdir(), "sky-tls-"));
		try {
			execFileSync(
				"openssl",
				[
					"req",
					"-x509",
					"-newkey",
					"ec",
					"-pkeyopt",
					"ec_paramgen_curve:P-256",
					"-nodes",
					"-days",
					"1",
					"-subj",
					"/CN=localhost",
					"-addext",
					"subjectAltName=IP:127.0.0.1",
					"-keyout",
					join(dir, "key.pem"),
					"-out",
					join(dir, "cert.pem"),
				],
				{ stdio: "ignore" },
			);
		} catch {
			rmSync(dir, { recursive: true, force: true });
			return; // openssl is not installed
		}
		const tls = {
			cert: readFileSync(join(dir, "cert.pem"), "utf8"),
			key: readFileSync(join(dir, "key.pem"), "utf8"),
		};
		rmSync(dir, { recursive: true, force: true });
		const base = (await start({}, tls)).replace("http:", "https:");
		const { port } = new URL(base);
		const response = await new Promise<{ status: number; cookie: string }>(
			(resolve, reject) => {
				const req = httpsRequest(
					{
						host: "127.0.0.1",
						port,
						path: "/api/login",
						method: "POST",
						ca: tls.cert,
						headers: json(`https://127.0.0.1:${port}`),
					},
					(res) => {
						res.resume();
						resolve({
							status: res.statusCode!,
							cookie: String(res.headers["set-cookie"] ?? ""),
						});
					},
				);
				req.on("error", reject);
				req.end(JSON.stringify({ username: "admin", password: INITIAL }));
			},
		);
		expect(response.status).toBe(200);
		expect(response.cookie).toMatch(/^__Host-fh_admin=.*Secure/);
	});
});
