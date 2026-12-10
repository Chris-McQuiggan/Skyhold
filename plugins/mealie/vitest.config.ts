import { defineProject } from "vitest/config";

export default defineProject({
	test: { name: "plugin-mealie", environment: "node" },
});
