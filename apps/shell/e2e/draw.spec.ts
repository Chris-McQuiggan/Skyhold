/**
 * Draw widget with real touch input: two fingers drawing at once must each leave a stroke (the
 * owner found on the panel that a second finger did not draw). Touches go through Chromium's
 * input pipeline (DevTools Input.dispatchTouchEvent), not synthetic DOM events, so the browser's
 * own touch handling (touch-action, gesture detection, pointer capture) takes part.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect, test } from "@playwright/test";

const shellDir = join(dirname(fileURLToPath(import.meta.url)), "..");

test("two fingers drawing at once each leave a stroke", async () => {
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [shellDir],
		env: {
			...env,
			SKYHOLD_DATA_DIR: mkdtempSync(join(tmpdir(), "skyhold-e2e-")),
			SKYHOLD_PLACEHOLDERS: "1",
		},
	});
	const page = await app.firstWindow();
	await page.locator('[data-widget-type="clock"]').waitFor();
	await page.locator('[data-app="draw"]').click();
	await page.locator('[data-target-id="zone:adult"]').click();
	const canvas = page.locator('[data-widget-type="draw"] canvas');
	await canvas.waitFor();
	const box = (await canvas.boundingBox())!;

	// Finger 1 draws down the left third, finger 2 down the right third, at the same time.
	const cdp = await page.context().newCDPSession(page);
	const at = (id: number, fx: number, fy: number) => ({
		id,
		x: box.x + box.width * fx,
		y: box.y + box.height * fy,
	});
	const both = (fy: number) => [at(1, 0.25, fy), at(2, 0.75, fy)];
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: both(0.2),
	});
	for (let fy = 0.25; fy <= 0.8; fy += 0.05)
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: both(fy),
		});
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchEnd",
		touchPoints: [],
	});

	const ink = await canvas.evaluate((el) => {
		const c = el as HTMLCanvasElement;
		const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
		let left = 0;
		let right = 0;
		for (let i = 3; i < data.length; i += 4) {
			if (!data[i]) continue;
			const x = ((i - 3) / 4) % c.width;
			if (x < c.width / 2) left++;
			else right++;
		}
		return { left, right };
	});
	expect(ink.left).toBeGreaterThan(100);
	expect(ink.right).toBeGreaterThan(100);
	await app.close();
});
