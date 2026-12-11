import { defineConfig } from "vitest/config";

// One Vitest run covers every workspace project (ADR-013).
export default defineConfig({
	test: {
		projects: ["packages/*", "apps/*", "plugins/*"],
		// Only with --coverage (`pnpm test:coverage`, and CI): fails under 90% of lines.
		coverage: {
			provider: "v8",
			include: [
				"packages/*/src/**/*.{ts,vue}",
				"apps/*/src/**/*.{ts,vue}",
				"plugins/*/src/**/*.{ts,vue}",
			],
			exclude: [
				"**/*.{test,spec}.ts",
				"**/*.d.ts",
				// Process entry points and dev-only stubs: they wire real Electron, sockets and the
				// browser together, so the Electron smoke suite exercises them, not Vitest.
				"apps/*/src/main.ts",
				"plugins/*/src/main.ts",
				"apps/shell/src/{plugin-launcher,preload,web-preload,snapshot-worker,bridge-port}.ts",
				"apps/shell/src/admin/{start,server-entry}.ts",
				"apps/system/src/helper.ts",
				"apps/ui/src/bridge/connect.ts",
				"apps/ui/src/dev/**",
			],
			thresholds: { lines: 90 },
			reporter: ["text-summary", "html", "json-summary"],
			reportsDirectory: "coverage",
		},
	},
});
