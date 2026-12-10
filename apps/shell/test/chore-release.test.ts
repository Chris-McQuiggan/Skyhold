import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const sourceScript = join(
	import.meta.dirname,
	"../../../scripts/chore-release.mjs",
);
let temp = "";
let checkout = "";

function git(...args: string[]) {
	return execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
}

function runRelease(...args: string[]) {
	return execFileSync(
		process.execPath,
		[join(checkout, "scripts/chore-release.mjs"), ...args],
		{ cwd: checkout, encoding: "utf8" },
	);
}

function createCheckout() {
	temp = mkdtempSync(join(tmpdir(), "skyhold-chore-release-"));
	checkout = join(temp, "checkout");
	mkdirSync(join(checkout, "scripts"), { recursive: true });
	copyFileSync(sourceScript, join(checkout, "scripts/chore-release.mjs"));
	writeFileSync(
		join(checkout, "package.json"),
		JSON.stringify({ name: "skyhold", private: true, version: "0.1.1" }),
	);
	execFileSync("git", ["init", "--quiet", "-b", "main"], { cwd: checkout });
	git("config", "user.name", "Release test");
	git("config", "user.email", "release-test@example.invalid");
	git("add", "package.json", "scripts/chore-release.mjs");
	git("commit", "--quiet", "-m", "initial");

	const remote = join(temp, "origin.git");
	execFileSync("git", ["init", "--quiet", "--bare", remote]);
	git("remote", "add", "origin", remote);
	git("push", "--quiet", "--set-upstream", "origin", "main");
}

afterEach(() => {
	if (temp) rmSync(temp, { recursive: true, force: true });
});

describe("release chore script", () => {
	it("updates, commits, tags, and pushes a release", () => {
		createCheckout();
		runRelease("1.0.0");

		expect(
			JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version,
		).toBe("1.0.0");
		expect(git("log", "-1", "--format=%s")).toBe("chore: release 1.0.0");
		expect(git("show", "--format=", "--name-only", "HEAD")).toBe(
			"package.json",
		);
		expect(git("rev-parse", "v1.0.0")).toBe(git("rev-parse", "HEAD"));
		expect(git("ls-remote", "--tags", "origin", "refs/tags/v1.0.0")).toContain(
			"refs/tags/v1.0.0",
		);
		expect(git("ls-remote", "origin", "refs/heads/main").split(/\s+/)[0]).toBe(
			git("rev-parse", "HEAD"),
		);
	});

	it("supports dry-run, local-only, untagged commits, and a custom message", () => {
		createCheckout();
		const dryRun = runRelease("1.2.0~rc1", "--dry-run", "--no-push");
		expect(dryRun).toContain("git tag v1.2.0-rc1");
		expect(dryRun).not.toContain("git push");
		expect(
			JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version,
		).toBe("0.1.1");

		runRelease(
			"1.2.0",
			"--no-push",
			"--no-tag",
			"--message",
			"chore: prepare candidate",
		);
		expect(git("log", "-1", "--format=%s")).toBe("chore: prepare candidate");
		expect(git("tag", "--list")).toBe("");
		expect(
			JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version,
		).toBe("1.2.0");
	});

	it("refuses a dirty worktree without changing the package version", () => {
		createCheckout();
		writeFileSync(join(checkout, "notes.txt"), "keep this");
		expect(() => runRelease("1.0.0")).toThrow();
		expect(
			JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version,
		).toBe("0.1.1");
	});
});
