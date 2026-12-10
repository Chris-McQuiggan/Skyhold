// Bundles the Electron main process (ESM) and the preload (CommonJS, required for sandboxed
// preloads). Workspace packages are bundled from source; Electron and native modules are not.
import { build } from "esbuild";

const common = {
	bundle: true,
	platform: "node",
	target: "node24",
	sourcemap: true,
	logLevel: "info",
};

await build({
	...common,
	entryPoints: ["src/main.ts"],
	outfile: "dist/main.mjs",
	format: "esm",
	external: ["electron", "better-sqlite3"],
	banner: {
		js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
	},
});

// The database snapshot copy runs in a worker thread (ADR-009).
await build({
	...common,
	entryPoints: ["src/snapshot-worker.ts"],
	outfile: "dist/snapshot-worker.mjs",
	format: "esm",
	external: ["better-sqlite3"],
});

// The admin server runs in its own utility process (ADR-031); Node.js built-ins only.
await build({
	...common,
	entryPoints: ["src/admin/server-entry.ts"],
	outfile: "dist/admin-server.mjs",
	format: "esm",
});

await build({
	...common,
	entryPoints: ["src/preload.ts"],
	outfile: "dist/preload.cjs",
	format: "cjs",
	external: ["electron"],
});

// The video resolution cap for capped web widget views (ADR-010); sandboxed, so CJS.
await build({
	...common,
	entryPoints: ["src/web-preload.ts"],
	outfile: "dist/web-preload.cjs",
	format: "cjs",
	external: ["electron"],
});
