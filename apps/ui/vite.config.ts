import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// The renderer is loaded from files by the Electron shell, so asset paths are relative.
export default defineConfig({
	base: "./",
	plugins: [vue()],
	build: { outDir: "dist", emptyOutDir: true, target: "esnext" },
	server: { port: 5173, strictPort: true },
});
