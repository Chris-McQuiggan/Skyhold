import { afterEach, describe, expect, it } from "vitest";
import { buttonByText, mountApp, openSettings, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

describe("timer sound setting", () => {
	it("offers the default tone and the sounds folder's files, and saves the choice", async () => {
		const { wrapper, core } = await mountApp();
		core.sounds.setFiles(["Our song.mp3"]);
		const settings = (await openSettings(wrapper, "General")).get(".sounds");
		expect(settings.text()).toContain("Default tone");
		await buttonByText(settings as never, "Our song").trigger("click");
		await settle();
		expect((core.settings.get() as { timerSound: string }).timerSound).toBe(
			"Our song.mp3",
		);
		core.stop();
	});

	it("offers the shipped tones and saves one by its id", async () => {
		const { wrapper, core } = await mountApp();
		const settings = (await openSettings(wrapper, "General")).get(".sounds");
		for (const name of ["Chime", "Marimba", "Kitchen bell", "Cuckoo"])
			expect(settings.text()).toContain(name);
		await buttonByText(settings as never, "Fanfare").trigger("click");
		await settle();
		expect((core.settings.get() as { timerSound: string }).timerSound).toBe(
			"fanfare",
		);
		core.stop();
	});
});
