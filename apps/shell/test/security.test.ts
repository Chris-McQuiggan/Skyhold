import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isAllowedUiNavigation, resolveUiAsset } from "../src/security";

describe("resolveUiAsset", () => {
	const root = "/app/ui/dist";
	it("maps skyhold://ui URLs into the build directory", () => {
		expect(resolveUiAsset(root, "skyhold://ui/index.html")).toBe(
			join(root, "index.html"),
		);
		expect(resolveUiAsset(root, "skyhold://ui/assets/a.js?x=1")).toBe(
			join(root, "assets/a.js"),
		);
		expect(resolveUiAsset(root, "skyhold://ui/")).toBe(
			join(root, "index.html"),
		);
	});

	it("refuses traversal, other hosts and other schemes", () => {
		// Dot segments, plain or encoded, can never leave the build directory.
		for (const url of [
			"skyhold://ui/../secret",
			"skyhold://ui/%2e%2e/%2e%2e/etc/passwd",
			"skyhold://ui/a/..%2f..%2f..%2fetc",
		]) {
			const file = resolveUiAsset(root, url);
			expect(file === null || file.startsWith(`${root}/`), url).toBe(true);
		}
		expect(resolveUiAsset(root, "skyhold://other/index.html")).toBeNull();
		expect(resolveUiAsset(root, "file:///etc/passwd")).toBeNull();
	});
});

describe("isAllowedUiNavigation", () => {
	it("allows only the renderer page itself", () => {
		const ui = "skyhold://ui/index.html";
		expect(
			isAllowedUiNavigation("skyhold://ui/index.html?fail=clock", ui),
		).toBe(true);
		expect(isAllowedUiNavigation("skyhold://ui/other.html", ui)).toBe(false);
		expect(isAllowedUiNavigation("https://example.com/", ui)).toBe(false);
		expect(
			isAllowedUiNavigation("http://localhost:5173/", "http://localhost:5173/"),
		).toBe(true);
		expect(isAllowedUiNavigation("not a url", ui)).toBe(false);
	});
});
