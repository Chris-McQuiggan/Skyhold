import { defineProject } from "vitest/config";

export default defineProject({
	test: { name: "system", environment: "node", include: ["test/**/*.test.ts"] },
});
