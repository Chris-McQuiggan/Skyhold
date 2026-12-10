import { defineProject } from "vitest/config";

export default defineProject({
	test: { name: "plugin-immich", environment: "node" },
});
