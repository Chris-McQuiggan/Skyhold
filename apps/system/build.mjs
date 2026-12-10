// Bundles the helper into one file the packaged Electron runs as Node.js (ADR-032).
import { build } from "esbuild";

await build({
	entryPoints: ["src/helper.ts"],
	outfile: "dist/helper.mjs",
	bundle: true,
	platform: "node",
	target: "node24",
	format: "esm",
	sourcemap: true,
	logLevel: "info",
});
