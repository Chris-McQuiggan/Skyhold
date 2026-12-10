// Bundles the plugin into one ES module for its utility process (ADR-012).
import { build } from "esbuild";

await build({
	entryPoints: ["src/main.ts"],
	outfile: "dist/plugin.mjs",
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	sourcemap: true,
	logLevel: "info",
});
