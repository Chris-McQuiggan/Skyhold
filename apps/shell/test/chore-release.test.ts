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
	git("remote", "set-head", "origin", "main");
}

afterEach(() => {
	if (temp) rmSync(temp, { recursive: true, force: true });
});

function version(ref = "HEAD") {
	return JSON.parse(git("show", `${ref}:package.json`)).version as string;
}

// Stands in for merging the release pull request: the remote's default branch takes the release
// branch, followed by an unrelated commit, as when master moves on before the tag is made.
function mergeOnRemote(branch: string) {
	git("switch", "--quiet", "main");
	git("merge", "--quiet", "--ff-only", branch);
	writeFileSync(join(checkout, "later.txt"), "later");
	git("add", "later.txt");
	git("commit", "--quiet", "-m", "later work");
	git("push", "--quiet", "origin", "main");
}

describe("release chore script", () => {
	it("prepares a release branch without touching the default branch", () => {
		createCheckout();
		const before = git("rev-parse", "main");
		const output = runRelease("1.0.0", "--no-pr");

		expect(output).toContain("pnpm chore:release 1.0.0 --tag");
		expect(git("branch", "--show-current")).toBe("chore/release-1.0.0");
		expect(version()).toBe("1.0.0");
		expect(git("log", "-1", "--format=%s")).toBe("chore: release 1.0.0");
		expect(git("show", "--format=", "--name-only", "HEAD")).toBe(
			"package.json",
		);
		expect(git("tag", "--list")).toBe("");
		expect(git("rev-parse", "origin/chore/release-1.0.0")).toBe(
			git("rev-parse", "HEAD"),
		);
		expect(git("ls-remote", "origin", "refs/heads/main").split(/\s+/)[0]).toBe(
			before,
		);
	});

	it("tags the merged release commit and pushes the tag", () => {
		createCheckout();
		runRelease("1.0.0", "--no-pr");
		const release = git("rev-parse", "HEAD");
		mergeOnRemote("chore/release-1.0.0");

		runRelease("1.0.0", "--tag");
		expect(git("rev-parse", "v1.0.0")).toBe(release);
		expect(git("ls-remote", "--tags", "origin", "refs/tags/v1.0.0")).toContain(
			release,
		);
	});

	it("refuses to tag a version the default branch does not have", () => {
		createCheckout();
		runRelease("1.0.0", "--no-pr");
		git("switch", "--quiet", "main");
		expect(() => runRelease("1.0.0", "--tag")).toThrow();
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses to prepare from another branch or a stale default branch", () => {
		createCheckout();
		git("switch", "--quiet", "--create", "feature");
		expect(() => runRelease("1.0.0", "--no-pr")).toThrow();
		git("switch", "--quiet", "main");
		git("commit", "--quiet", "--allow-empty", "-m", "not pushed");
		expect(() => runRelease("1.0.0", "--no-pr")).toThrow();
		expect(version()).toBe("0.1.1");
	});

	it("releases in one step with --direct", () => {
		createCheckout();
		runRelease("1.0.0", "--direct");

		expect(version()).toBe("1.0.0");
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
		const dryRun = runRelease("1.2.0~rc1", "--dry-run");
		expect(dryRun).toContain("git switch --create chore/release-1.2.0-rc1");
		expect(dryRun).toContain("git push --set-upstream origin");
		expect(dryRun).toContain("gh pr create");
		expect(version("main")).toBe("0.1.1");
		expect(git("branch", "--show-current")).toBe("main");

		runRelease(
			"1.2.0",
			"--direct",
			"--no-push",
			"--no-tag",
			"--message",
			"chore: prepare candidate",
		);
		expect(git("log", "-1", "--format=%s")).toBe("chore: prepare candidate");
		expect(git("tag", "--list")).toBe("");
		expect(version()).toBe("1.2.0");
	});

	it("refuses a dirty worktree without changing the package version", () => {
		createCheckout();
		writeFileSync(join(checkout, "notes.txt"), "keep this");
		expect(() => runRelease("1.0.0", "--no-pr")).toThrow();
		expect(() => runRelease("1.0.0", "--direct")).toThrow();
		expect(
			JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version,
		).toBe("0.1.1");
	});
});
