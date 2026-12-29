/**
 * Plugins in their own utility processes (ADR-012): the bundled Mealie, Immich and Jellyfin plugins run
 * against the fake servers from their unit tests, served over HTTP, and their data reaches the
 * renderer through capabilities, queries and the media path. Run `pnpm build` first.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect, test } from "@playwright/test";
import { fakeImmich, KEY } from "../../../plugins/immich/test/fake-immich";
import {
	fakeJellyfin,
	TOKEN as JELLYFIN_TOKEN,
} from "../../../plugins/jellyfin/test/fake-jellyfin";
import { fakeMealie, TOKEN } from "../../../plugins/mealie/test/fake-mealie";

const shellDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Serve a fake's `fetch` over HTTP on a free port. */
async function serve(
	fetchImpl: typeof fetch,
): Promise<{ url: string; close(): void }> {
	const server = http.createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		const headers: Record<string, string> = {};
		for (const [k, v] of Object.entries(req.headers))
			headers[
				k === "x-api-key"
					? k
					: k.replace(/(^|-)([a-z])/g, (m) => m.toUpperCase())
			] = String(v);
		const r = await fetchImpl(`http://127.0.0.1${req.url}`, {
			method: req.method,
			headers,
			...(chunks.length ? { body: Buffer.concat(chunks).toString() } : {}),
		});
		res.writeHead(r.status, Object.fromEntries(r.headers));
		res.end(Buffer.from(await r.arrayBuffer()));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

test("Mealie and Immich plugins feed the Recipe widget and the Photos element", async () => {
	const mealie = await serve(fakeMealie().fetch);
	const immich = await serve(fakeImmich().fetch);
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-plugins-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [
				{
					instanceId: "mealie",
					plugin: "mealie",
					settings: { url: mealie.url },
					credentialsFromEnv: { token: "FH_E2E_MEALIE" },
				},
				{
					instanceId: "immich",
					plugin: "immich",
					settings: { url: immich.url },
					credentialsFromEnv: { apiKey: "FH_E2E_IMMICH" },
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: {
			...env,
			SKYHOLD_DATA_DIR: dataDir,
			FH_E2E_MEALIE: TOKEN,
			FH_E2E_IMMICH: KEY,
		},
	});
	try {
		const page = await app.firstWindow();
		const photo = page.locator('[data-widget-type="photos"] img').first();
		await expect(photo).toBeVisible({ timeout: 15_000 });
		expect(
			await photo.evaluate((img: HTMLImageElement) => img.naturalWidth),
		).toBeGreaterThan(0);

		await page.locator('[data-app="recipes"]').click();
		await page.locator('[data-target-id="zone:adult"]').click();
		const recipe = page.locator('[data-widget-type="recipes"]');
		await expect(recipe).toContainText("Chicken and leek pie");
		await recipe.locator(".card").first().click();
		await recipe.getByRole("button", { name: "Start", exact: true }).click();
		await expect(recipe).toContainText("Step 1 of 3");
		// The step text says "8 minutes": the plugin offers a timer, which starts only on a tap.
		await expect(
			recipe.getByRole("button", { name: /Start 8 min/ }),
		).toBeVisible();
	} finally {
		await app.close();
		mealie.close();
		immich.close();
	}
});

test("a recipe with a long ingredient list can be navigated in the shared zone", async () => {
	const fake = fakeMealie();
	const [pie] = fake.data.recipes;
	if (!pie) throw new Error("no fixture recipe");
	// No step references an ingredient, so every step shows the whole list.
	pie.recipeInstructions = ["Simmer for 10 minutes. ".repeat(20), "Serve."].map(
		(text, i) => ({
			id: `step-${i}`,
			title: "",
			text: i === 0 ? `${text} Then rest for 5 minutes.` : text,
			ingredientReferences: [],
		}),
	);
	pie.recipeIngredient = Array.from({ length: 20 }, (_, i) => ({
		quantity: null,
		unit: null,
		food: null,
		note: `Ingredient ${i + 1}`,
		display: `Ingredient ${i + 1}`,
		referenceId: `ing-${i}`,
	})) as never;
	const mealie = await serve(fake.fetch);
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-recipe-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [
				{
					instanceId: "mealie",
					plugin: "mealie",
					settings: { url: mealie.url },
					credentialsFromEnv: { token: "FH_E2E_MEALIE" },
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: { ...env, SKYHOLD_DATA_DIR: dataDir, FH_E2E_MEALIE: TOKEN },
	});
	try {
		const page = await app.firstWindow();
		for (const zone of ["shared", "adult"]) {
			await page.locator('[data-app="recipes"]').click();
			await page.locator(`[data-target-id="zone:${zone}"]`).click();
			const recipe = page.locator('[data-widget-type="recipes"]');
			await recipe.locator(".card").first().click();
			await recipe.getByRole("button", { name: "Start", exact: true }).click();
			const next = recipe.getByRole("button", { name: "Next step" });
			const timer = recipe.getByRole("button", { name: /Start 10 min/ });
			const ingredients = recipe.locator(".recipe__cook-ingredients");
			await expect(timer).toBeVisible();
			// Clear of the frame's bar (under the content, or a rail beside it in a short frame), and
			// not clipped by the frame.
			const bar = (await recipe.locator(".frame__bar").boundingBox())!;
			const box = (await next.boundingBox())!;
			const frame = (await recipe.boundingBox())!;
			const apart =
				box.x + box.width <= bar.x + 1 ||
				bar.x + bar.width <= box.x + 1 ||
				box.y + box.height <= bar.y + 1 ||
				bar.y + bar.height <= box.y + 1;
			expect(apart).toBe(true);
			expect(box.y + box.height).toBeLessThanOrEqual(
				frame.y + frame.height + 1,
			);
			const left = await ingredients.boundingBox();
			const right = await timer.boundingBox();
			expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
			await expect(ingredients.locator("[data-scroll-down]")).toBeVisible();
			await next.click();
			await expect(recipe).toContainText("Step 2 of 2");
			await recipe.getByRole("button", { name: "Previous" }).click();
			await recipe.getByRole("button", { name: "Close" }).click();
			await expect(recipe).toHaveCount(0);
		}
	} finally {
		await app.close();
		mealie.close();
	}
});

test("the Jellyfin plugin feeds the Watch widget's guide and plays through the media path", async () => {
	const jellyfin = await serve(fakeJellyfin().fetch);
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-jellyfin-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			experimental: true,
			plugins: [
				{
					instanceId: "jellyfin",
					plugin: "jellyfin",
					settings: { url: jellyfin.url },
					credentialsFromEnv: { accessToken: "FH_E2E_JELLYFIN" },
					grants: ["media:unbounded"],
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: {
			...env,
			SKYHOLD_DATA_DIR: dataDir,
			FH_E2E_JELLYFIN: JELLYFIN_TOKEN,
		},
	});
	try {
		const page = await app.firstWindow();
		// Not pinned to the dock: open it from Apps.
		await page.locator('[data-dock="apps"]').click({ timeout: 15_000 });
		await page.locator('[data-app="watch"]').click();
		await page.locator('[data-target-id="zone:adult"]').click();
		const watch = page.locator('[data-widget-type="watch"]');
		await expect(watch.locator("[data-watch-guide]")).toContainText(
			"News at Now",
			{ timeout: 15_000 },
		);
		await watch.getByRole("tab", { name: "Films" }).click();
		// The continue-watching strip loads on its own and may list the same film: pick the poster.
		await watch
			.locator(".watch__posters")
			.getByRole("button", { name: /The Lighthouse Keeper/ })
			.click();
		// Playback of the fake's bytes fails at once, which clears the video's address again, so
		// record every address it gets rather than catching the one it has.
		const addresses = await page.evaluateHandle(() => {
			const seen: string[] = [];
			const note = () => {
				for (const v of document.querySelectorAll("video")) {
					const src = v.getAttribute("src");
					if (src) seen.push(src);
				}
			};
			new MutationObserver((records) => {
				for (const r of records) if (r.oldValue) seen.push(r.oldValue);
				note();
			}).observe(document.body, {
				subtree: true,
				childList: true,
				attributes: true,
				attributeFilter: ["src"],
				attributeOldValue: true,
			});
			return seen;
		});
		await watch.locator('[data-watch="resume"]').click();
		await expect
			.poll(async () => (await addresses.jsonValue()).join("\n"))
			.toMatch(/_media\/jellyfin\/st-/);
		// The fake's bytes are not a real film: the widget says playback stopped.
		await expect(watch.locator("[data-watch-error]")).toBeVisible({
			timeout: 15_000,
		});
	} finally {
		await app.close();
		jellyfin.close();
	}
});

test("the jellyfin web widget is a view in its frame, hidden under dialogs and kept in scope", async () => {
	const jellyfin = await serve(fakeJellyfin().fetch);
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-web-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			experimental: true,
			plugins: [
				{
					instanceId: "jellyfin",
					plugin: "jellyfin",
					settings: { url: jellyfin.url },
					credentialsFromEnv: { accessToken: "FH_E2E_JELLYFIN" },
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: {
			...env,
			SKYHOLD_DATA_DIR: dataDir,
			FH_E2E_JELLYFIN: JELLYFIN_TOKEN,
		},
	});
	/** The web view's URL, bounds and visibility, from the main process. */
	const view = () =>
		app.evaluate(({ BaseWindow }) => {
			const win = BaseWindow.getAllWindows()[0]!;
			for (const child of win.contentView.children) {
				const wc = (child as Electron.WebContentsView).webContents;
				if (wc && wc.getURL().includes("/web/"))
					return {
						url: wc.getURL(),
						bounds: child.getBounds(),
						visible: child.getVisible(),
					};
			}
			return null;
		});
	try {
		const page = await app.firstWindow();
		await page.locator('[data-dock="apps"]').click({ timeout: 15_000 });
		await page.locator('[data-app="web-jellyfin-jellyfin"]').click();
		await page.locator('[data-target-id="zone:adult"]').click();
		const place = page.locator("[data-web-widget] .web__place");
		await expect(place).toBeVisible();
		await expect
			.poll(async () => (await view())?.visible, { timeout: 15_000 })
			.toBe(true);
		const v = (await view())!;
		// Exactly one view was made for it: a second would load, and could play, unseen.
		const viewCount = () =>
			app.evaluate(
				({ BaseWindow }) =>
					BaseWindow.getAllWindows()[0]!.contentView.children.length,
			);
		expect(await viewCount()).toBe(2);
		expect(v.url).toBe(`${jellyfin.url}/web/`);
		const rect = await place.evaluate((el) => {
			const r = el.getBoundingClientRect();
			return { x: r.left, y: r.top, width: r.width, height: r.height };
		});
		expect(Math.abs(v.bounds.x - rect.x)).toBeLessThanOrEqual(1);
		expect(Math.abs(v.bounds.y - rect.y)).toBeLessThanOrEqual(1);
		expect(Math.abs(v.bounds.width - rect.width)).toBeLessThanOrEqual(1);
		expect(Math.abs(v.bounds.height - rect.height)).toBeLessThanOrEqual(1);
		// A dialog over it hides the view, so the dialog can be seen and used.
		await page.locator('[data-dock="apps"]').click();
		await expect.poll(async () => (await view())?.visible).toBe(false);
		await page.keyboard.press("Escape");
		const scrim = page.locator(".sky-dialog__scrim");
		if (await scrim.isVisible()) await scrim.click({ force: true });
		await expect.poll(async () => (await view())?.visible).toBe(true);
		// A press on a field opens the frame's keyboard, which types into the page (spike S1).
		const inPage = <T>(code: string) =>
			app.evaluate(({ BaseWindow }, js) => {
				const win = BaseWindow.getAllWindows()[0]!;
				for (const child of win.contentView.children) {
					const wc = (child as Electron.WebContentsView).webContents;
					if (wc && wc.getURL().includes("/web/"))
						return wc.executeJavaScript(js);
				}
			}, code) as Promise<T>;
		const keyboard = page.locator('[data-widget-type^="web-"] .sky-kb');
		// The page's own focus opens nothing: no one pressed it.
		await inPage('document.getElementById("q").focus()');
		await page.waitForTimeout(1_000);
		const at = await inPage<{ x: number; y: number; z: number }>(
			'(() => { const r = document.getElementById("q").getBoundingClientRect(); return { x: r.left + 10, y: r.top + 10, z: devicePixelRatio }; })()',
		);
		await expect(keyboard).toHaveCount(0);
		await app.evaluate(({ BaseWindow }, p) => {
			const win = BaseWindow.getAllWindows()[0]!;
			for (const child of win.contentView.children) {
				const wc = (child as Electron.WebContentsView).webContents;
				if (!wc || !wc.getURL().includes("/web/")) continue;
				const z = wc.getZoomFactor();
				const xy = { x: Math.round(p.x * z), y: Math.round(p.y * z) };
				wc.sendInputEvent({
					type: "mouseDown",
					button: "left",
					clickCount: 1,
					...xy,
				});
				wc.sendInputEvent({
					type: "mouseUp",
					button: "left",
					clickCount: 1,
					...xy,
				});
			}
		}, at);
		await expect(keyboard).toBeVisible({ timeout: 5_000 });
		const full = (await view())!.bounds.height;
		expect(full).toBeLessThan(v.bounds.height);
		const key = (name: string) =>
			keyboard.getByRole("button", { name, exact: true }).click();
		await key("h");
		await key("i");
		await key("x");
		await key("Delete");
		await key("123");
		await key("#+=");
		await key("_");
		await expect
			.poll(() => inPage('document.getElementById("q").value'))
			.toBe("hi_");
		await key("Enter");
		await expect.poll(() => inPage("document.title")).toBe("hi_");
		await key("Hide keyboard");
		await expect(keyboard).toHaveCount(0);
		// Leaving the scope is blocked, and the widget says where it tried to go.
		await app.evaluate(({ BaseWindow }) => {
			const win = BaseWindow.getAllWindows()[0]!;
			for (const child of win.contentView.children) {
				const wc = (child as Electron.WebContentsView).webContents;
				if (wc && wc.getURL().includes("/web/"))
					void wc.executeJavaScript('document.getElementById("out").click()');
			}
		});
		await expect(page.locator("[data-web-widget]")).toContainText(
			"example.com is outside this app",
		);
		expect((await view())?.url).toBe(`${jellyfin.url}/web/`);
	} finally {
		await app.close();
		jellyfin.close();
	}
});

test("a recipe opens in Mealie's own page, and its step is read above the controls when expanded", async () => {
	const fake = fakeMealie();
	const pages: string[] = [];
	const mealie = await serve(async (input, init) => {
		const path = new URL(String(input)).pathname;
		if (path.startsWith("/api/")) return fake.fetch(input, init);
		pages.push(path);
		return new Response("<h1>Mealie page</h1>", {
			headers: { "Content-Type": "text/html" },
		});
	});
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-mealie-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [
				{
					instanceId: "mealie",
					plugin: "mealie",
					settings: { url: mealie.url },
					credentialsFromEnv: { token: "FH_E2E_MEALIE" },
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		SKYHOLD_DATA_DIR: dataDir,
		SKYHOLD_DEBUG: "1",
		FH_E2E_MEALIE: TOKEN,
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({ args: [shellDir], env });
	const shots = process.env.FH_E2E_SHOTS;
	try {
		const page = await app.firstWindow();
		await page
			.locator('[data-app="recipes"]')
			.first()
			.waitFor({ timeout: 15_000 });
		await expect
			.poll(
				() =>
					page.evaluate(async () => {
						const invoke = (
							window as unknown as {
								__skyholdInvoke(
									c: string,
									a: object,
								): Promise<{ status: string }>;
							}
						).__skyholdInvoke;
						const r = await invoke("widget.open", {
							type: "recipes",
							recipe: "Chicken and leek pie",
							target: { zone: "adult" },
						});
						return r.status;
					}),
				{ timeout: 15_000 },
			)
			.toBe("ok");
		const recipe = page.locator('[data-widget-type="recipes"]');
		const open = recipe.locator("[data-recipe-open-page]");
		await expect(open).toHaveText("Mealie");
		if (shots) await page.screenshot({ path: join(shots, "recipe.png") });
		await open.click();
		await expect
			.poll(() => pages.filter((p) => p.startsWith("/g/")))
			.toEqual(["/g/home/r/chicken-and-leek-pie"]);
		// Straight to the recipe, beside the Recipe widget.
		expect(pages).not.toContain("/");
		await expect(recipe).toBeVisible();
		await page.locator('[data-widget-type^="web-"] [data-frame-close]').click();
		await recipe.getByRole("button", { name: "Start", exact: true }).click();
		await expect(recipe.locator("[data-recipe-lifted]")).toHaveCount(0);
		await recipe.getByRole("button", { name: "Expand" }).click();
		const lifted = recipe.locator("[data-recipe-lifted]");
		await expect(lifted).toBeVisible();
		await page.waitForTimeout(500);
		if (shots) await page.screenshot({ path: join(shots, "cook.png") });
		// A step that fits is shown once.
		await expect(recipe.locator(".recipe__step")).toHaveCount(1);
		// Every control is below what is only read.
		const bottom = await lifted.evaluate(
			(el) => el.getBoundingClientRect().bottom,
		);
		const tops = await recipe
			.locator("button")
			.evaluateAll((all) => all.map((b) => b.getBoundingClientRect().top));
		expect(Math.min(...tops)).toBeGreaterThanOrEqual(bottom - 1);
	} finally {
		await app.close();
		mealie.close();
	}
});

test("a photo zooms with two fingers, and swipes to the next one", async () => {
	const immich = await serve(fakeImmich().fetch);
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-photo-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [
				{
					instanceId: "immich",
					plugin: "immich",
					settings: { url: immich.url },
					credentialsFromEnv: { apiKey: "FH_E2E_IMMICH" },
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		SKYHOLD_DATA_DIR: dataDir,
		SKYHOLD_DEBUG: "1",
		FH_E2E_IMMICH: KEY,
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({ args: [shellDir], env });
	try {
		const page = await app.firstWindow();
		await page
			.locator('[data-widget-type="photos"] img')
			.first()
			.waitFor({ timeout: 15_000 });
		await page.evaluate(() =>
			(
				window as unknown as {
					__skyholdInvoke(c: string, a: object): Promise<unknown>;
				}
			).__skyholdInvoke("widget.open", {
				type: "photos",
				target: { zone: "adult" },
			}),
		);
		const widget = page.locator('.frame--app[data-widget-type="photos"]');
		await widget.locator(".photos__thumb").first().click();
		const stage = widget.locator("[data-photo-stage]");
		const image = stage.locator("img");
		await stage.waitFor();
		await page.waitForTimeout(300);
		const box = (await stage.boundingBox())!;
		const cdp = await page.context().newCDPSession(page);
		const touch = (
			type: "touchStart" | "touchMove" | "touchEnd",
			points: Array<[number, number]>,
		) =>
			cdp.send("Input.dispatchTouchEvent", {
				type,
				touchPoints: points.map(([fx, fy], id) => ({
					id,
					x: box.x + box.width * fx,
					y: box.y + box.height * fy,
				})),
			});
		const scale = () =>
			image.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
		const first = await image.getAttribute("src");
		// Two fingers apart.
		await touch("touchStart", [
			[0.45, 0.5],
			[0.55, 0.5],
		]);
		for (let d = 0.06; d <= 0.15; d += 0.01)
			await touch("touchMove", [
				[0.5 - d, 0.5],
				[0.5 + d, 0.5],
			]);
		await touch("touchEnd", []);
		expect(await scale()).toBeGreaterThan(2);
		// Zoomed, one finger moves it rather than the list.
		await touch("touchStart", [[0.8, 0.5]]);
		for (let x = 0.75; x >= 0.2; x -= 0.05)
			await touch("touchMove", [[x, 0.5]]);
		await touch("touchEnd", []);
		expect(await scale()).toBeGreaterThan(2);
		expect(
			await image.evaluate(
				(el) => new DOMMatrix(getComputedStyle(el).transform).e,
			),
		).toBeLessThan(0);
		for (let i = 0; i < 6; i++) {
			const out = widget.locator("[data-photo-zoom-out]");
			if (await out.isDisabled()) break;
			await out.click();
		}
		expect(await scale()).toBe(1);
		// Whole again, the same movement goes to the next photo.
		await touch("touchStart", [[0.8, 0.5]]);
		for (let x = 0.75; x >= 0.2; x -= 0.05)
			await touch("touchMove", [[x, 0.5]]);
		await touch("touchEnd", []);
		await expect.poll(() => image.getAttribute("src")).not.toBe(first);
		if (process.env.FH_E2E_SHOTS)
			await page.screenshot({
				path: join(process.env.FH_E2E_SHOTS, "photo.png"),
			});
	} finally {
		await app.close();
		immich.close();
	}
});

test("a web app whose page cannot load says so, and shows it once it can", async () => {
	const fake = fakeMealie();
	let up = false;
	const mealie = await serve(async (input, init) => {
		const path = new URL(String(input)).pathname;
		if (path.startsWith("/api/")) return fake.fetch(input, init);
		return new Response("<h1>Mealie page</h1>", {
			headers: { "Content-Type": "text/html" },
		});
	});
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-fail-"));
	// Nothing listens here until the test starts something.
	const gate = http.createServer((_q, res) => {
		up = true;
		res.writeHead(200, { "Content-Type": "text/html" });
		res.end("<h1>Back</h1>");
	});
	await new Promise<void>((r) => gate.listen(0, "127.0.0.1", r));
	const { port } = gate.address() as AddressInfo;
	await new Promise((r) => gate.close(r));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [
				{
					instanceId: "mealie",
					plugin: "mealie",
					settings: { url: `http://127.0.0.1:${port}` },
					credentialsFromEnv: { token: "FH_E2E_MEALIE" },
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		SKYHOLD_DATA_DIR: dataDir,
		FH_E2E_MEALIE: TOKEN,
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({ args: [shellDir], env });
	const visible = () =>
		app.evaluate(
			({ BaseWindow }) =>
				BaseWindow.getAllWindows()[0]!.contentView.children[1]?.getVisible() ??
				false,
		);
	try {
		const page = await app.firstWindow();
		await page.locator('[data-dock="apps"]').click({ timeout: 15_000 });
		await page.locator('[data-app="web-mealie-mealie"]').click();
		await page.locator('[data-target-id="zone:adult"]').click();
		const tile = page.locator("[data-web-failed]");
		await expect(tile).toContainText("could not be loaded");
		expect(await visible()).toBe(false);
		await new Promise<void>((r) => gate.listen(port, "127.0.0.1", r));
		await tile.getByRole("button", { name: "Try again" }).click();
		await expect(tile).toHaveCount(0);
		await expect.poll(visible).toBe(true);
		expect(up).toBe(true);
	} finally {
		await app.close();
		gate.close();
		mealie.close();
	}
});

/** Stands in for YouTube: silent videos, where Shift+N goes on to the next one. */
const VIDEO_PAGE = `<!doctype html><title>YouTube</title><input id="search"><audio id="video" loop></audio><script>
	const video = document.getElementById("video");
	const wav = new Uint8Array(44 + 8000).fill(128);
	const head = new DataView(wav.buffer);
	[..."RIFF"].forEach((c, i) => (wav[i] = c.charCodeAt(0)));
	[..."WAVEfmt "].forEach((c, i) => (wav[8 + i] = c.charCodeAt(0)));
	[..."data"].forEach((c, i) => (wav[36 + i] = c.charCodeAt(0)));
	head.setUint32(4, 36 + 8000, true);
	head.setUint32(16, 16, true);
	head.setUint16(20, 1, true);
	head.setUint16(22, 1, true);
	head.setUint32(24, 8000, true);
	head.setUint32(28, 8000, true);
	head.setUint16(32, 1, true);
	head.setUint16(34, 8, true);
	head.setUint32(40, 8000, true);
	video.src = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
	const show = () => {
		const title = "Video " + new URLSearchParams(location.search).get("v");
		navigator.mediaSession.metadata = new MediaMetadata({ title });
	};
	const go = (n) => {
		history.pushState({}, "", "/watch?v=" + n);
		show();
	};
	addEventListener("popstate", show);
	addEventListener("keydown", (e) => {
		if (e.key === "N" && e.shiftKey && e.target === document.body)
			go(1 + Number(new URLSearchParams(location.search).get("v")));
	});
</script>`;

test("a web app goes on to its next video and back, and is muted, from Now playing", async () => {
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-skip-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [{ instanceId: "youtube", plugin: "youtube", settings: {} }],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		SKYHOLD_DATA_DIR: dataDir,
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({ args: [shellDir], env });
	/** Runs in the web app's page, as a person who has touched it. */
	const inPage = <T>(code: string) =>
		app.evaluate(({ webContents }, js) => {
			const wc = webContents
				.getAllWebContents()
				.find((w) => w.getURL().startsWith("https://www.youtube.com/"));
			return wc?.executeJavaScript(js, true);
		}, code) as Promise<T>;
	const muted = () =>
		app.evaluate(({ webContents }) =>
			webContents
				.getAllWebContents()
				.find((w) => w.getURL().startsWith("https://www.youtube.com/"))
				?.isAudioMuted(),
		);
	try {
		const page = await app.firstWindow();
		await app.evaluate(({ session }, html) => {
			session
				.fromPartition("persist:youtube")
				.protocol.handle(
					"https",
					() =>
						new Response(html, { headers: { "Content-Type": "text/html" } }),
				);
		}, VIDEO_PAGE);
		await page.locator('[data-dock="apps"]').click({ timeout: 15_000 });
		await page.locator('[data-app="web-youtube-youtube"]').click();
		await page.locator('[data-target-id="zone:adult"]').click();
		await expect
			.poll(() => inPage("document.readyState"), { timeout: 15_000 })
			.toBe("complete");
		await inPage("go(1); video.play()");
		const now = page.locator("[data-web-now-playing]");
		await expect(now).toContainText("Video 1", { timeout: 15_000 });
		const button = (name: string) =>
			now.getByRole("button", { name, exact: true });
		// Nothing came before the first one.
		await expect(button("Previous")).toHaveCount(0);

		// The key is not typed into the field that has the focus.
		await inPage("document.getElementById('search').focus()");
		await button("Next").click();
		await expect(now).toContainText("Video 2", { timeout: 15_000 });
		expect(await inPage("document.getElementById('search').value")).toBe("");
		expect(await inPage("video.paused")).toBe(false);

		await button("Media").click();
		await now.getByRole("button", { name: "Mute" }).click();
		await expect.poll(muted).toBe(true);
		await button("Previous").click();
		await expect(now).toContainText("Video 1", { timeout: 15_000 });
		expect(await muted()).toBe(true);
		await button("Turn the sound on").click();
		await expect.poll(muted).toBe(false);
	} finally {
		await app.close();
	}
});
