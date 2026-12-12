import { describe, expect, it } from "vitest";
import { sameSecret } from "../src/admin/account";

describe("sameSecret", () => {
	it("compares whole strings, after NFC normalisation", () => {
		expect(sameSecret("correct horse", "correct horse")).toBe(true);
		expect(sameSecret("correct horse", "correct horsf")).toBe(false);
		expect(sameSecret("abc", "abc\u0000")).toBe(false);
		expect(sameSecret("abcd", "abc")).toBe(false);
		expect(sameSecret("", "")).toBe(true);
		expect(sameSecret("", "a")).toBe(false);
		expect(sameSecret("café", "café")).toBe(true);
	});
});
