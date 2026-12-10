import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import messages from "../locales/en-GB/admin.json";
import LoginPage from "../src/LoginPage.vue";
import PasswordPage from "../src/PasswordPage.vue";
import { i18n } from "../src/i18n";

const attrs = (el: Element) =>
	Object.fromEntries(
		["name", "type", "autocomplete", "minlength", "maxlength", "readonly"].map(
			(a) => [a, el.getAttribute(a)],
		),
	);

describe("password manager support (R9)", () => {
	it("the sign-in page is a real form with username and current-password", () => {
		const w = mount(LoginPage, { global: { plugins: [i18n] } });
		const form = w.find("form");
		expect(form.attributes("method")).toBe("post");
		const inputs = w.findAll("input").map((i) => attrs(i.element));
		expect(inputs).toEqual([
			expect.objectContaining({ name: "username", autocomplete: "username" }),
			expect.objectContaining({
				name: "password",
				type: "password",
				autocomplete: "current-password",
			}),
		]);
		for (const label of w.findAll("label")) expect(label.text()).not.toBe("");
		expect(w.html()).not.toContain('autocomplete="off"');
		expect(w.find("button[type=submit]").exists()).toBe(true);
	});

	it("the change-password page has the username, current and new passwords", () => {
		const w = mount(PasswordPage, {
			props: { username: "admin", forced: true },
			global: { plugins: [i18n] },
		});
		const inputs = w.findAll("input").map((i) => attrs(i.element));
		expect(inputs).toEqual([
			expect.objectContaining({
				name: "username",
				autocomplete: "username",
				readonly: "",
			}),
			expect.objectContaining({ autocomplete: "current-password" }),
			expect.objectContaining({
				autocomplete: "new-password",
				minlength: "12",
				maxlength: "256",
			}),
			expect.objectContaining({
				autocomplete: "new-password",
				minlength: "12",
				maxlength: "256",
			}),
		]);
		expect(
			(w.find("input[name=username]").element as HTMLInputElement).value,
		).toBe("admin");
	});
});

describe("showing a password", () => {
	it("toggles between hidden and shown, keeping the field's own attributes", async () => {
		const w = mount(LoginPage, { global: { plugins: [i18n] } });
		const input = () => w.get("input[name=password]");
		const peek = w.get("button.peek");
		expect(peek.attributes("type")).toBe("button");
		expect(peek.attributes("aria-label")).toBe("Show password");
		expect(peek.attributes("aria-pressed")).toBe("false");
		await input().setValue("secret value");
		await peek.trigger("click");
		expect(input().attributes("type")).toBe("text");
		expect(input().attributes("autocomplete")).toBe("current-password");
		expect((input().element as HTMLInputElement).value).toBe("secret value");
		expect(peek.attributes("aria-label")).toBe("Hide password");
		expect(peek.attributes("aria-pressed")).toBe("true");
		await peek.trigger("click");
		expect(input().attributes("type")).toBe("password");
	});
});

describe("messages", () => {
	it("defines every literal message key the GUI uses", () => {
		const src = join(import.meta.dirname, "../src");
		const files = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
				d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)],
			);
		const missing: string[] = [];
		for (const file of files(src).filter((f) => /\.(vue|ts)$/.test(f))) {
			const text = readFileSync(file, "utf8");
			for (const m of text.matchAll(/\bt\(\s*"([a-zA-Z0-9_.-]+)"/g)) {
				const value = m[1]!
					.split(".")
					.reduce<unknown>(
						(o, k) => (o as Record<string, unknown> | undefined)?.[k],
						messages,
					);
				if (typeof value !== "string") missing.push(`${file}: ${m[1]}`);
			}
		}
		expect(missing).toEqual([]);
	});
});
