import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createJellyfinPlugin } from "../src/plugin";
import { BASE, fakeJellyfin, KIDS_TOKEN, TOKEN } from "./fake-jellyfin";

const dir = () => mkdtempSync(join(tmpdir(), "sky-jellyfin-signin-"));

describe("signing in from the admin remote (D9)", () => {
	it("signs in with Quick Connect under the instance's own device id", async () => {
		const fake = fakeJellyfin();
		const plugin = createJellyfinPlugin({ fetch: fake.fetch });
		const dataDir = dir();
		const settings = { url: BASE, deviceName: "Skyhold (kitchen)" };
		const started = await plugin.signIn!({
			settings,
			dataDir,
			action: "quick-connect",
		});
		expect(started).toMatchObject({ status: "code", code: "482913" });
		const state = (started as { state: string }).state;
		expect(
			await plugin.signIn!({ settings, dataDir, action: "poll", state }),
		).toEqual({ status: "pending" });
		fake.approved = true;
		const done = await plugin.signIn!({
			settings,
			dataDir,
			action: "poll",
			state,
		});
		expect(done).toEqual({
			status: "done",
			credentials: { accessToken: TOKEN },
			account: "Skyhold",
			warnings: [],
		});
		// Every request named the device the instance will use; none carried a token.
		const deviceId = readFileSync(join(dataDir, "device-id"), "utf8");
		for (const c of fake.calls) {
			expect(c.headers.authorization).toContain(`DeviceId="${deviceId}"`);
			expect(c.headers.authorization).toContain('Device="Skyhold (kitchen)"');
			expect(c.headers.authorization).not.toContain("Token=");
		}
		expect(
			await plugin.signIn!({ settings, dataDir, action: "poll", state: "old" }),
		).toMatchObject({ status: "failed", code: "expired" });
	});

	it("signs in once with a password, warning about a child's user policy", async () => {
		const fake = fakeJellyfin();
		fake.data.kid.Policy!.EnableAllFolders = true;
		fake.data.kid.Policy!.BlockUnratedItems = [];
		const plugin = createJellyfinPlugin({ fetch: fake.fetch });
		const settings = { url: BASE, presentation: "kids" };
		const done = await plugin.signIn!({
			settings,
			dataDir: dir(),
			action: "password",
			username: "kids",
			password: "right-password-not-real",
		});
		expect(done).toMatchObject({
			status: "done",
			credentials: { accessToken: KIDS_TOKEN },
		});
		const warnings = (done as { warnings: string[] }).warnings.join("\n");
		expect(warnings).toMatch(/Every library/);
		expect(warnings).toMatch(/without a rating/);
		expect(
			await plugin.signIn!({
				settings,
				dataDir: dir(),
				action: "password",
				username: "kids",
				password: "wrong",
			}),
		).toMatchObject({ status: "failed", code: "auth" });
	});

	it("explains a server without Quick Connect or too old, and signs out", async () => {
		const fake = fakeJellyfin();
		fake.quickConnect = false;
		const plugin = createJellyfinPlugin({ fetch: fake.fetch });
		const settings = { url: BASE };
		expect(
			await plugin.signIn!({
				settings,
				dataDir: dir(),
				action: "quick-connect",
			}),
		).toMatchObject({ status: "failed", code: "refused" });
		fake.version = "10.11.0";
		expect(
			await plugin.signIn!({
				settings,
				dataDir: dir(),
				action: "quick-connect",
			}),
		).toMatchObject({ status: "failed", code: "not-supported" });
		expect(
			await plugin.signIn!({
				settings,
				dataDir: dir(),
				action: "sign-out",
				credentials: { accessToken: TOKEN },
			}),
		).toEqual({ status: "signed-out" });
		expect(fake.calls.at(-1)).toMatchObject({
			method: "POST",
			path: "/Sessions/Logout",
		});
	});

	it("declares the jellyfin web widget for a standard instance only", () => {
		const plugin = createJellyfinPlugin();
		expect(
			plugin.webWidgets!({ url: "https://media.example.lan:8920" }),
		).toEqual([
			expect.objectContaining({
				key: "jellyfin",
				startUrl: "https://media.example.lan:8920/web/",
				scope: { kind: "domain", host: "media.example.lan" },
				media: true,
				holdWhileOpen: true,
			}),
		]);
		expect(
			plugin.webWidgets!({
				url: "https://media.example.lan",
				presentation: "kids",
			}),
		).toEqual([]);
	});
});
