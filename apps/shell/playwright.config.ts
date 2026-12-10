import { defineConfig } from "@playwright/test";

// Thin Electron smoke suite (ADR-013). Run after `pnpm build`; needs a display (CI uses xvfb).
export default defineConfig({
	testDir: "e2e",
	timeout: 60_000,
	workers: 1,
	reporter: [["list"]],
});
