import { defineProject } from "vitest/config";

export default defineProject({
	test: { name: "plugin-home-assistant", environment: "node" },
});
