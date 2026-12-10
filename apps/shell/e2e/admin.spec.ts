/**
 * Admin remote end to end (ADR-031): the real shell starts the admin server in its utility
 * process; the test signs in over HTTP (TLS off for the test), is forced to change the initial
 * password, sets the settings PIN, and sees the panel ask for it. Plain HTTP keeps the test free
 * of certificates; the HTTPS path is covered by the server's unit tests.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { _electron as electron, expect, test } from "@playwright/test";
import { fakeJellyfin } from "../../../plugins/jellyfin/test/fake-jellyfin";

const shellDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 18_443;
const BASE = `http://127.0.0.1:${PORT}`;
const INITIAL = "initial e2e password";
const NEXT = "the new e2e password";

test("first sign-in, forced password change, and the PIN reaching the panel", async () => {
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-admin-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			admin: { port: PORT, tls: "off", allowFrom: ["127.0.0.0/8", "::1/128"] },
		}),
	);
	const env = { ...(process.env as Record<string, string>) };
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: {
			...env,
			SKYHOLD_DATA_DIR: dataDir,
			SKYHOLD_ADMIN_PASSWORD: INITIAL,
		},
	});
	try {
		const page = await app.firstWindow();
		await page.locator("nav").waitFor();
		const headers = {
			"Content-Type": "application/json",
			Origin: BASE,
			"X-Skyhold-Admin": "1",
		};
		let login: Response | null = null;
		await expect
			.poll(async () => {
				login = await fetch(`${BASE}/api/login`, {
					method: "POST",
					headers,
					body: JSON.stringify({ username: "admin", password: INITIAL }),
				}).catch(() => null);
				return login?.status ?? 0;
			})
			.toBe(200);
		expect(await login!.json()).toEqual({
			result: { mustChangePassword: true },
		});
		const cookie = login!.headers.get("set-cookie")!.split(";")[0]!;
		expect(cookie).toMatch(/^fh_admin=/);
		const call = (path: string, body: unknown) =>
			fetch(`${BASE}${path}`, {
				method: "POST",
				headers: { ...headers, Cookie: cookie },
				body: JSON.stringify(body),
			});

		expect((await call("/api/op/pin.set", { pin: "2468" })).status).toBe(403);
		expect(
			(await call("/api/password", { current: INITIAL, next: NEXT })).status,
		).toBe(200);
		expect((await call("/api/op/pin.set", { pin: "2468" })).status).toBe(200);

		// The panel asks for the PIN at once.
		await page.locator('[data-dock="apps"]').click();
		await page.locator('[data-apps="settings"]').click();
		await expect(
			page.locator('[role="dialog"][aria-label="Settings"]'),
		).toContainText("Unlock settings");

		// The GUI is served, with the sign-in form password managers expect.
		const html = await (await fetch(`${BASE}/login`)).text();
		expect(html).toContain('<div id="app">');
	} finally {
		await app.close();
	}
});

test("signs a Jellyfin instance in with Quick Connect from the admin remote", async () => {
	// The fake Jellyfin over HTTP, as the plugin's own process reaches it.
	const fake = fakeJellyfin();
	const server = http.createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		const r = await fake.fetch(`http://127.0.0.1${req.url}`, {
			method: req.method,
			headers: Object.fromEntries(
				Object.entries(req.headers).map(([k, v]) => [k, String(v)]),
			),
			...(chunks.length ? { body: Buffer.concat(chunks).toString() } : {}),
		});
		res.writeHead(r.status, Object.fromEntries(r.headers));
		res.end(Buffer.from(await r.arrayBuffer()));
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-signin-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			admin: { port: PORT, tls: "off", allowFrom: ["127.0.0.0/8", "::1/128"] },
			experimental: true,
			plugins: [
				{ instanceId: "jellyfin", plugin: "jellyfin", settings: { url } },
			],
		}),
	);
	const env = { ...(process.env as Record<string, string>) };
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: {
			...env,
			SKYHOLD_DATA_DIR: dataDir,
			SKYHOLD_ADMIN_PASSWORD: INITIAL,
		},
	});
	try {
		const page = await app.firstWindow();
		await page.locator("nav").waitFor();
		const headers = {
			"Content-Type": "application/json",
			Origin: BASE,
			"X-Skyhold-Admin": "1",
		};
		let cookie = "";
		await expect
			.poll(async () => {
				const r = await fetch(`${BASE}/api/login`, {
					method: "POST",
					headers,
					body: JSON.stringify({ username: "admin", password: INITIAL }),
				}).catch(() => null);
				if (r?.status === 200)
					cookie = r.headers.get("set-cookie")!.split(";")[0]!;
				return r?.status ?? 0;
			})
			.toBe(200);
		const call = async (path: string, body: unknown) =>
			(await (
				await fetch(`${BASE}${path}`, {
					method: "POST",
					headers: { ...headers, Cookie: cookie },
					body: JSON.stringify(body),
				})
			).json()) as { result?: Record<string, unknown>; error?: unknown };
		await call("/api/password", { current: INITIAL, next: NEXT });
		// No key store on a test machine: accept plaintext storage for the test's data directory.
		await call("/api/op/credentials.acknowledgePlaintext", {});
		const instances = await call("/api/op/signIn.status", {});
		expect(instances.result).toMatchObject({
			instances: [{ instanceId: "jellyfin", signedIn: false }],
		});
		const started = await call("/api/op/signIn.start", {
			instanceId: "jellyfin",
			method: "quick-connect",
		});
		expect(started.result).toMatchObject({ status: "code", code: "482913" });
		const signInId = started.result!.signInId as string;
		expect((await call("/api/op/signIn.poll", { signInId })).result).toEqual({
			status: "pending",
		});
		fake.approved = true;
		const done = await call("/api/op/signIn.poll", { signInId });
		expect(done.result).toMatchObject({
			status: "done",
			account: "Skyhold",
		});
		// The instance restarted with the token and reached Jellyfin as the hub's user.
		await expect
			.poll(() =>
				fake.calls.some(
					(c) =>
						c.path === "/Users/Me" &&
						/Token="/.test(c.headers.authorization ?? ""),
				),
			)
			.toBe(true);
		// The token is never shown to the administrator.
		const status = await call("/api/op/signIn.status", {});
		expect(status.result).toMatchObject({
			instances: [{ instanceId: "jellyfin", signedIn: true }],
		});
		expect(JSON.stringify([started, done, status])).not.toContain(
			"test-token-not-real",
		);
	} finally {
		await app.close();
		server.close();
	}
});
