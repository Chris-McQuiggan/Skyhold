import { _electron as electron, expect, test } from "@playwright/test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("repeated failed starts show the health screen, and a clean stop forgets them", async () => {
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-safe-"));
	const now = Date.now();
	const marker = join(dataDir, "startup.json");
	writeFileSync(marker, JSON.stringify([now - 3000, now - 2000, now - 1000]));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [
				{ instanceId: "cast", plugin: "dlna", settings: {}, grants: [] },
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		SKYHOLD_DATA_DIR: dataDir,
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({
		args: [resolve(import.meta.dirname, "..")],
		env,
	});
	try {
		const page = await app.firstWindow();
		const safe = page.locator("[data-safe-mode]");
		await expect(safe).toBeVisible({ timeout: 15_000 });
		await expect(safe.getByRole("button")).toHaveText(/Start normally/);
		await expect(page.locator(".settings__status")).not.toContainText("cast");
	} finally {
		await app.close();
	}
	expect(existsSync(marker)).toBe(false);
});
