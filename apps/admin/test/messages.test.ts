import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import { saysText } from "../src/i18n";
import { message } from "../src/use";

/** The hub's own API text, in the console's language (ADR-043). */
describe("admin API messages", () => {
	it("words the hub's message from the locale file, with its parameters", () => {
		const e = new ApiError(400, "weak-password", "Use at least 12 characters", {
			says: { key: "api.password.tooShort", params: { count: 12 } },
		});
		expect(message(e)).toBe("Use at least 12 characters");
		expect(
			message(
				new ApiError(501, "not-available", "Kiosk settings is …", {
					says: {
						key: "api.notAvailable",
						params: { what: { key: "api.feature.kiosk" } },
					},
				}),
			),
		).toBe("Kiosk settings is not available on this hub yet");
	});

	it("falls back to the wording for the code, then to the hub's English", () => {
		expect(message(new ApiError(403, "cross-site", "English"))).toBe(
			"Request refused",
		);
		expect(
			message(
				new ApiError(429, "too-many-attempts", "English", undefined, 30_000),
			),
		).toBe("Too many failed attempts; wait 30 seconds and try again");
		expect(message(new ApiError(400, "made-up", "The hub's English"))).toBe(
			"The hub's English",
		);
		// A key the console does not have keeps the English the hub sent with it.
		expect(
			message(
				new ApiError(400, "x", "Sent English", {
					says: { key: "api.unknownKey", text: "Sent English" },
				}),
			),
		).toBe("Sent English");
	});

	it("joins the hub's problems to its message", () => {
		expect(
			message(
				new ApiError(400, "invalid-config", "The configuration was not saved", {
					problems: ["a: b"],
					messages: [
						{
							key: "api.keyForNoInstance",
							params: { instance: "a", key: "token" },
						},
					],
					says: { key: "api.configNotSaved" },
				}),
			),
		).toMatch(/a: no such plugin instance for its key token/);
	});

	it("keeps the English when nothing was worded", () => {
		expect(saysText(undefined, "English")).toBe("English");
		expect(saysText({ key: "api.signInFirst" }, "English")).toBe(
			"Sign in first",
		);
	});
});
