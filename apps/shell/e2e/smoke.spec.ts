/**
 * Electron smoke suite (ADR-013): boots the windowed shell with the dev-stub adapter and checks
 * the M1 behaviour end to end. Behaviour detail is covered by Vitest; keep this suite small.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	_electron as electron,
	expect,
	test,
	type ElectronApplication,
	type Page,
} from "@playwright/test";

const shellDir = join(dirname(fileURLToPath(import.meta.url)), "..");

async function launch(
	env: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
	const childEnv: Record<string, string> = {
		...(process.env as Record<string, string>),
	};
	delete childEnv.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: {
			...childEnv,
			SKYHOLD_DATA_DIR: mkdtempSync(join(tmpdir(), "skyhold-e2e-")),
			// No plugins run here: show every element so the suite can reach them.
			SKYHOLD_PLACEHOLDERS: "1",
			...env,
		},
	});
	const page = await app.firstWindow();
	await page.locator('[data-widget-type="clock"]').waitFor();
	return { app, page };
}

test("boots into the ambient view with the dock", async () => {
	const { app, page } = await launch();
	await expect(page.locator("nav")).toContainText("Home");
	await expect(page.locator('[data-band-id="glance"]')).toBeVisible();
	await app.close();
});

test("opens a widget by tap and target, then closes it", async () => {
	const { app, page } = await launch();
	await page.locator('[data-app="recipes"]').click();
	await expect(
		page.getByText("Where should Recipes open? Tap a target"),
	).toBeVisible();
	await page.locator('[data-target-id="zone:adult"]').click();
	const recipe = page.locator('[data-widget-type="recipes"]');
	await expect(recipe).toBeVisible();
	await expect(page.locator('[data-widget-type="clock"]')).toBeVisible();
	await expect(page.locator('[data-widget-type="photos"]')).toHaveCount(0);
	await expect(
		page.locator('[data-widget-type="ambient-timers"]'),
	).toBeVisible();
	await recipe.getByRole("button", { name: "Close" }).click();
	await expect(recipe).toHaveCount(0);
	await app.close();
});

test("a failing widget shows an unavailable tile and the rest keeps working", async () => {
	const { app, page } = await launch({ SKYHOLD_FAIL: "clock" });
	await expect(
		page.locator('[data-widget-type="clock"] [role="alert"]'),
	).toBeVisible();
	await expect(
		page.locator('[data-widget-type="weather"] [role="alert"]'),
	).toHaveCount(0);
	await page.locator('[data-app="draw"]').click();
	await page.locator('[data-target-id="zone:shared"]').click();
	await expect(page.locator('[data-widget-type="draw"]')).toBeVisible();
	await app.close();
});

test("switching locale changes the interface strings", async () => {
	const { app, page } = await launch();
	await page.getByRole("button", { name: "Apps" }).click();
	await page.locator('[data-apps="settings"]').click();
	await page.getByRole("button", { name: "Deutsch" }).click();
	await expect(page.locator("nav")).toContainText("Start");
	await app.close();
});

test("drags an app icon onto a target", async () => {
	const { app, page } = await launch();
	const icon = await page.locator('[data-app="recipes"]').boundingBox();
	await page.mouse.move(icon!.x + icon!.width / 2, icon!.y + icon!.height / 2);
	await page.mouse.down();
	await page.mouse.move(icon!.x + icon!.width / 2, icon!.y - 40, { steps: 5 });
	const target = await page
		.locator('[data-target-id="zone:shared"]')
		.boundingBox();
	await page.mouse.move(
		target!.x + target!.width / 2,
		target!.y + target!.height / 2,
		{ steps: 10 },
	);
	await page.mouse.up();
	await expect(page.locator('[data-widget-type="recipes"]')).toBeVisible();
	await app.close();
});

test("a mouse drag scrolls like a finger, even over a picture, without pressing", async () => {
	const { app, page } = await launch();
	await page.evaluate(() => {
		const list = document.createElement("div");
		list.id = "list";
		list.style.cssText =
			"position:absolute;left:100px;top:300px;width:600px;height:400px;overflow-x:hidden;overflow-y:auto;z-index:999;background:#fff";
		const png =
			"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
		list.innerHTML = `<img src="${png}" style="display:block;width:600px;height:300px"><button id="press" style="display:block;width:600px;height:2000px">x</button>`;
		document.querySelector("main.canvas")!.appendChild(list);
		(window as unknown as { pressed: number }).pressed = 0;
		document.getElementById("press")!.addEventListener("click", () => {
			(window as unknown as { pressed: number }).pressed++;
		});
	});
	const box = (await page.locator("#list").boundingBox())!;
	const drag = async (fromY: number) => {
		await page.mouse.move(box.x + 100, fromY);
		await page.mouse.down();
		for (let i = 1; i <= 10; i++)
			await page.mouse.move(box.x + 100, fromY - i * 10);
		await page.mouse.up();
	};
	// From the picture (a native image drag would cancel the gesture), then from the button.
	await drag(box.y + box.height * 0.6);
	const afterPicture = await page.evaluate(
		() => document.getElementById("list")!.scrollTop,
	);
	expect(afterPicture).toBeGreaterThan(100);
	// Now over the button, which the drag must not press.
	await drag(box.y + box.height * 0.6);
	const result = await page.evaluate(() => ({
		top: document.getElementById("list")!.scrollTop,
		pressed: (window as unknown as { pressed: number }).pressed,
	}));
	expect(result.top).toBeGreaterThan(afterPicture + 100);
	expect(result.pressed).toBe(0);
	await app.close();
});

test("draws with a mouse whose moves arrive as a pen (WSLg)", async () => {
	const { app, page } = await launch();
	await page.locator('[data-app="draw"]').click();
	await page.locator('[data-target-id="zone:adult"]').click();
	const canvas = page.locator('[data-widget-type="draw"] canvas');
	await canvas.waitFor();
	const inked = await canvas.evaluate((el) => {
		const r = el.getBoundingClientRect();
		const at = (f: number) => ({
			clientX: r.left + r.width * f,
			clientY: r.top + r.height * f,
		});
		const send = (
			type: string,
			pointerId: number,
			pointerType: string,
			buttons: number,
			f: number,
		) =>
			el.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					cancelable: true,
					pointerId,
					pointerType,
					buttons,
					...at(f),
				}),
			);
		// As logged under WSLg: press as mouse 1, moves as pen 2, release as mouse 1.
		send("pointerdown", 1, "mouse", 1, 0.2);
		for (const f of [0.3, 0.4, 0.5]) send("pointermove", 2, "pen", 1, f);
		send("pointerup", 1, "mouse", 0, 0.5);
		const c = el as HTMLCanvasElement;
		const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
		let n = 0;
		for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
		return n;
	});
	expect(inked).toBeGreaterThan(100);
	await app.close();
});

test("a toast shows above an open dialog", async () => {
	const { app, page } = await launch({ SKYHOLD_DEBUG: "1" });
	await page.locator('[data-dock="apps"]').click();
	await expect(page.locator('[role="dialog"]')).toBeVisible();
	await page.evaluate(() =>
		(
			window as unknown as {
				__skyholdInvoke(id: string, args: unknown): Promise<unknown>;
			}
		).__skyholdInvoke("notify.raise", {
			urgency: "info",
			title: "Toast on top",
		}),
	);
	const toast = page.getByText("Toast on top");
	await expect(toast).toBeVisible();
	const onTop = await toast.evaluate((el) => {
		const r = el.getBoundingClientRect();
		const hit = document.elementFromPoint(
			r.left + r.width / 2,
			r.top + r.height / 2,
		);
		return !!hit && (el === hit || el.contains(hit) || hit.contains(el));
	});
	expect(onTop).toBe(true);
	await app.close();
});

test("edits the layout by dragging from the picker, and by tapping an element and a place", async () => {
	const { app, page } = await launch();
	await page.locator('[data-dock="apps"]').click();
	await page.locator('[data-apps="settings"]').click();
	await page.getByRole("tab", { name: "Display" }).click();
	await page.getByRole("button", { name: "Edit layout" }).click();
	const bandOf = (type: string) =>
		page
			.locator(`[data-placeholder="${type}"]`)
			.evaluate((el) =>
				el.closest("[data-band-id]")!.getAttribute("data-band-id"),
			);
	const lights = page.locator('[data-element="lights"]');
	// The strip holds more elements than fit.
	await lights.evaluate((el) => el.scrollIntoView({ inline: "center" }));
	const chip = (await lights.boundingBox())!;
	const row = (await page.locator('[data-band-id="agenda"]').boundingBox())!;
	const x = chip.x + chip.width / 2;
	await page.mouse.move(x, chip.y + chip.height / 2);
	await page.mouse.down();
	await page.mouse.move(x, chip.y - 40, { steps: 4 });
	await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2, {
		steps: 8,
	});
	await expect(page.locator('[data-gap="row"]')).toBeVisible();
	await page.mouse.up();
	await expect(page.locator('[data-placeholder="lights"]')).toBeVisible();
	expect(await bandOf("lights")).toBe("agenda");
	// What is held crosses the real bridge here, which the test DOM does not check.
	const photos = (await page
		.locator('[data-placeholder="photos"]')
		.boundingBox())!;
	await page.mouse.click(
		photos.x + photos.width / 4,
		photos.y + photos.height / 4,
	);
	await page.locator('[data-place="shared/2"]').click();
	await expect
		.poll(() => bandOf("photos"), { message: "photos moved" })
		.toBe("shared");
	await app.close();
});
