import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { repository, version } from "../../../package.json";
import { i18n } from "../src/i18n";
import SourceNotice from "../src/SourceNotice.vue";

describe("source notice (AGPL section 13)", () => {
	it("links the repository in package.json and names the running version", () => {
		const w = mount(SourceNotice, { global: { plugins: [i18n] } });
		const link = w.get("[data-source-notice] a");
		expect(link.attributes("href")).toBe(repository.url);
		expect(link.text()).toBe("Source code");
		expect(w.text()).toContain(`Skyhold ${version}`);
		expect(w.text()).toContain("AGPL");
	});
});
