import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import {
	SkyButton,
	SkyChoice,
	SkyIcon,
	SkyIconPicker,
	SkyKeyboard,
	SkySlider,
	SkyTabs,
	SkyToggle,
	isPalmContact,
} from "../src";

describe("SkyIcon status variants", () => {
	it("provides app-state names for the existing and sleep symbols", () => {
		const paths = (name: string) =>
			mount(SkyIcon, { props: { name, size: 18 } })
				.findAll("path")
				.map((path) => path.attributes("d"));

		expect(paths("active")).toEqual(paths("eye"));
		expect(paths("idle")).toEqual(paths("clock"));
		expect(paths("hidden")).toEqual(paths("eyeOff"));
		expect(paths("paused")).toEqual(paths("pause"));
		expect(paths("asleep")).not.toEqual(paths("square"));
	});
});

describe("SkyIconPicker", () => {
	it("shows its placeholder, without an icon, while none is chosen", () => {
		const w = mount(SkyIconPicker, {
			props: {
				label: "Icon",
				options: [{ id: "book", label: "Book" }],
				modelValue: "",
				placeholder: "Default",
			},
		});
		const value = w.get(".sky-icon-picker__value");
		expect(value.text()).toBe("Default");
		expect(value.find("svg").exists()).toBe(false);
	});

	it("shows labelled choices, updates its value, and closes accessibly", async () => {
		const w = mount(SkyIconPicker, {
			props: {
				label: "Icon",
				options: [
					{ id: "book", label: "Book" },
					{ id: "music", label: "Music" },
				],
				modelValue: "book",
				"onUpdate:modelValue": (value: string) =>
					w.setProps({ modelValue: value }),
			},
		});
		const picker = w.get("details");
		const summary = picker.get("summary");
		expect(summary.text()).toContain("Book");
		await summary.trigger("click");
		expect((picker.element as HTMLDetailsElement).open).toBe(true);

		const music = picker.get('[data-icon-choice="music"]');
		expect(music.attributes("aria-pressed")).toBe("false");
		expect(music.get("svg").element.tagName).toBe("svg");
		await music.trigger("click");
		expect(w.emitted("update:modelValue")).toEqual([["music"]]);
		expect(music.attributes("aria-pressed")).toBe("true");
		expect((picker.element as HTMLDetailsElement).open).toBe(false);
		expect(summary.text()).toContain("Music");

		await summary.trigger("click");
		await music.trigger("keydown", { key: "Escape" });
		expect((picker.element as HTMLDetailsElement).open).toBe(false);
	});
});

describe("SkyButton", () => {
	it("renders a labelled button and emits clicks", async () => {
		const w = mount(SkyButton, { props: { label: "Home", icon: "home" } });
		expect(w.text()).toBe("Home");
		await w.trigger("click");
		expect(w.emitted("click")).toHaveLength(1);
	});

	it("uses the label as the accessible name when icon-only", () => {
		const w = mount(SkyButton, {
			props: { label: "Close", icon: "close", iconOnly: true },
		});
		expect(w.attributes("aria-label")).toBe("Close");
		expect(w.text()).toBe("");
	});
});

describe("SkyToggle", () => {
	it("is a switch bound to v-model", async () => {
		const w = mount(SkyToggle, {
			props: {
				label: "Dark",
				modelValue: false,
				"onUpdate:modelValue": (v: boolean) => w.setProps({ modelValue: v }),
			},
		});
		const sw = w.get('[role="switch"]');
		expect(sw.attributes("aria-checked")).toBe("false");
		await sw.trigger("click");
		expect(sw.attributes("aria-checked")).toBe("true");
	});
});

describe("SkySlider", () => {
	it("emits once on release and keeps the value until the reported one changes", async () => {
		const w = mount(SkySlider, { props: { label: "Brightness", value: 40 } });
		const input = w.get("input");
		const shown = () => w.get(".sky-slider__value").text();
		input.element.value = "70";
		await input.trigger("input");
		expect(w.emitted("change")).toBeUndefined();
		// A report that arrives during the drag does not move it.
		await w.setProps({ value: 41 });
		expect(shown()).toBe("70");
		await input.trigger("change");
		expect(w.emitted("change")).toEqual([[70]]);
		expect(shown()).toBe("70");
		await w.setProps({ value: 69 });
		expect(shown()).toBe("69");
		w.unmount();
	});
});

describe("SkyTabs", () => {
	it("marks the selected tab", async () => {
		const w = mount(SkyTabs, {
			props: {
				label: "Views",
				tabs: [
					{ id: "a", label: "Agenda" },
					{ id: "w", label: "Week" },
				],
				modelValue: "a",
				"onUpdate:modelValue": (v: string) => w.setProps({ modelValue: v }),
			},
		});
		await w.findAll('[role="tab"]')[1]!.trigger("click");
		expect(
			w.findAll('[role="tab"]').map((t) => t.attributes("aria-selected")),
		).toEqual(["false", "true"]);
	});

	it("stands in a column for a short app, still choosing by tap", async () => {
		const w = mount(SkyTabs, {
			props: {
				label: "Views",
				vertical: true,
				tabs: [
					{ id: "a", label: "Agenda" },
					{ id: "w", label: "Week" },
				],
				modelValue: "a",
				"onUpdate:modelValue": (v: string) => w.setProps({ modelValue: v }),
			},
		});
		expect(w.get('[role="tablist"]').attributes("aria-orientation")).toBe(
			"vertical",
		);
		await w.findAll('[role="tab"]')[1]!.trigger("click");
		expect(w.props("modelValue")).toBe("w");
	});
});

describe("SkyKeyboard", () => {
	const layout = {
		letters: [
			["q", "w"],
			["a", "s"],
			["z", "x"],
		],
		shifted: [
			["Q", "W"],
			["A", "S"],
			["Z", "X"],
		],
		symbols: [
			["1", "2"],
			["@", "#"],
			["!", "?"],
		],
		more: [
			["~", "`"],
			["{", "}"],
			["<", ">"],
		],
		labels: {
			space: "space",
			enter: "Enter",
			shift: "Shift",
			symbols: "123",
			more: "=\\<",
			letters: "ABC",
			backspace: "Delete",
			close: "Close keyboard",
		},
	};
	const rows = (compact: boolean) =>
		mount(SkyKeyboard, { props: { layout, compact } })
			.findAll(".sky-kb__row")
			.map((r) =>
				r.findAll("button").map((b) => b.attributes("aria-label") ?? b.text()),
			);

	it("has four rows, the last with the page, space, enter and close keys", () => {
		expect(rows(false)).toEqual([
			["q", "w"],
			["a", "s"],
			["Shift", "z", "x", "Delete"],
			["123", "space", "Enter", "Close keyboard"],
		]);
	});

	it("folds the last row into the others where only three fit", () => {
		expect(rows(true)).toEqual([
			["123", "q", "w", "Delete"],
			["a", "s", "Enter", "Close keyboard"],
			["Shift", "z", "x", "space"],
		]);
	});

	it("types and closes from the compact rows", async () => {
		const w = mount(SkyKeyboard, { props: { layout, compact: true } });
		await w.get('[aria-label="space"]').trigger("click");
		await w.get('button[aria-label="Close keyboard"]').trigger("click");
		expect(w.emitted("key")).toEqual([[" "]]);
		expect(w.emitted("close")).toHaveLength(1);
	});

	it("lights a pressed key from pointerdown, for at least a moment after a quick tap", async () => {
		vi.useFakeTimers();
		try {
			const w = mount(SkyKeyboard, { props: { layout } });
			const key = w.findAll("button").find((b) => b.text() === "q")!;
			const other = w.findAll("button").find((b) => b.text() === "w")!;
			const lit = (b: typeof key) =>
				b.element.classList.contains("sky-kb__key--down");

			await key.trigger("pointerdown", { pointerId: 1 });
			await other.trigger("pointerdown", { pointerId: 2 });
			expect(lit(key) && lit(other)).toBe(true);

			// A quick tap stays lit until the minimum has passed.
			await key.trigger("pointerup", { pointerId: 1 });
			expect(lit(key)).toBe(true);
			vi.advanceTimersByTime(100);
			expect(lit(key)).toBe(false);
			expect(lit(other)).toBe(true);

			// A longer press goes out on release.
			vi.advanceTimersByTime(200);
			await other.trigger("pointercancel", { pointerId: 2 });
			expect(lit(other)).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("SkyChoice", () => {
	it("offers each option as a button and marks the chosen one pressed", async () => {
		const w = mount(SkyChoice, {
			props: {
				label: "Theme",
				options: [
					{ id: "light", label: "Light" },
					{ id: "dark", label: "Dark" },
				],
				modelValue: "light",
				"onUpdate:modelValue": (v: string) => w.setProps({ modelValue: v }),
			},
		});
		const buttons = () => w.findAll("button");
		expect(buttons().map((b) => b.attributes("role"))).toEqual([
			undefined,
			undefined,
		]);
		await buttons()[1]!.trigger("click");
		expect(buttons().map((b) => b.attributes("aria-pressed"))).toEqual([
			"false",
			"true",
		]);
		expect(w.get('[role="group"]').attributes("aria-label")).toBe("Theme");
	});
});

describe("isPalmContact", () => {
	const policy = { enabled: true, maxContactPx: 40 };
	it("ignores large touch contacts only", () => {
		expect(
			isPalmContact({ width: 80, height: 60, pointerType: "touch" }, policy),
		).toBe(true);
		expect(
			isPalmContact({ width: 12, height: 12, pointerType: "touch" }, policy),
		).toBe(false);
		expect(
			isPalmContact({ width: 80, height: 60, pointerType: "pen" }, policy),
		).toBe(false);
		expect(
			isPalmContact(
				{ width: 80, height: 60, pointerType: "touch" },
				{ ...policy, enabled: false },
			),
		).toBe(false);
	});
});
