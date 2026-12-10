import { defineConfig } from "vitest/config";

// One Vitest run covers every workspace project (ADR-013).
export default defineConfig({
	test: {
		projects: ["packages/*", "apps/*", "plugins/*"],
	},
});
