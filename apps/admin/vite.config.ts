import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// Served by the admin server at the origin's root; every GUI route loads index.html.
// `pnpm --filter @skyhold/admin dev` proxies /api to a hub started with the admin remote on
// (SKYHOLD_ADMIN_DEV_TARGET, default https://localhost:8443).
const target = process.env.SKYHOLD_ADMIN_DEV_TARGET ?? "https://localhost:8443";

export default defineConfig({
	base: "/",
	plugins: [vue()],
	build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
	server: {
		port: 5174,
		strictPort: true,
		proxy: {
			// The hub checks Origin against its own origin, so the proxy presents that one.
			"/api": {
				target,
				secure: false,
				changeOrigin: true,
				headers: { Origin: target },
			},
		},
	},
});
