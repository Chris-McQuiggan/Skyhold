#!/usr/bin/env node
// Releases in two steps, because the default branch accepts changes only through pull requests:
//
//   pnpm chore:release 1.0.0           version commit on a release branch, pushed, PR opened
//   pnpm chore:release 1.0.0 --tag     after the PR is merged: tag the merged commit and push it
//
// --direct keeps the one-step release (commit, tag and push the current branch) for a fork or
// forge without branch protection. Run with --help for every option.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const usage = `Usage: pnpm chore:release <version> [options]

Without --tag or --direct, prepares a release: from an up-to-date default branch, commits the
version on a new branch chore/release-<version>, pushes it and opens a pull request with the
GitHub CLI (gh) when it is installed. Merge the pull request, then run the same command with
--tag to tag the merged commit, which starts the release workflow.

Options:
  --tag              Tag the merged release commit on the remote's default branch and push the tag
  --direct           Commit, tag and push the current branch in one step (no pull request)
  --dry-run          Check preconditions and print the actions without changing anything
  --no-push          Leave the commit (and, with --direct or --tag, the tag) local
  --no-pr            Push the release branch without opening a pull request
  --no-tag           With --direct, do not create or push a tag
  --remote <name>    Use this Git remote (default: origin)
  --base <branch>    The default branch (default: the remote's HEAD, else master)
  --message <text>   Use this commit message (default: chore: release <version>)
  --help             Show this help

Versions use the package format, for example 1.0.0 or 1.0.0~rc1. Release candidate
tags replace '~' with '-', for example v1.0.0-rc1. Start with a clean worktree.`;

function parseArgs(args) {
	const options = {
		tag: false,
		direct: false,
		dryRun: false,
		noPush: false,
		noPr: false,
		noTag: false,
		remote: "origin",
		base: null,
		message: null,
	};
	const flags = {
		"--tag": "tag",
		"--direct": "direct",
		"--dry-run": "dryRun",
		"--no-push": "noPush",
		"--no-pr": "noPr",
		"--no-tag": "noTag",
	};
	const values = {
		"--remote": "remote",
		"--base": "base",
		"--message": "message",
	};
	const positional = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") continue;
		if (arg === "--help") return { ...options, help: true, version: null };
		if (flags[arg]) options[flags[arg]] = true;
		else if (values[arg]) {
			const value = args[++i];
			if (!value || value.startsWith("--"))
				throw new Error(`${arg} needs a value`);
			options[values[arg]] = value;
		} else if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
		else positional.push(arg);
	}
	if (positional.length !== 1)
		throw new Error("Provide exactly one version.\n\n" + usage);
	if (options.tag && options.direct)
		throw new Error("Use --tag or --direct, not both");
	if (options.noTag && !options.direct)
		throw new Error("--no-tag applies only with --direct");
	return { ...options, help: false, version: positional[0] };
}

function capture(command, args) {
	return execFileSync(command, args, {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
}

function succeeds(command, args) {
	try {
		capture(command, args);
		return true;
	} catch {
		return false;
	}
}

function run(command, args, dryRun) {
	if (dryRun) {
		console.log(`$ ${[command, ...args].join(" ")}`);
		return;
	}
	execFileSync(command, args, { cwd: root, stdio: "inherit" });
}

function versionAt(ref) {
	try {
		return JSON.parse(capture("git", ["show", `${ref}:package.json`])).version;
	} catch {
		return null;
	}
}

function requireCleanWorktree() {
	if (
		capture("git", ["status", "--porcelain", "--untracked-files=normal"]).trim()
	)
		throw new Error("The worktree must be clean before preparing a release");
}

function requireRemote(remote) {
	const remotes = capture("git", ["remote"]).split("\n").filter(Boolean);
	if (!remotes.includes(remote))
		throw new Error(`No Git remote named ${remote}`);
}

function requireNoTag(tag, remote, checkRemote) {
	if (succeeds("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tag}`]))
		throw new Error(`Local tag ${tag} already exists`);
	if (
		checkRemote &&
		capture("git", ["ls-remote", "--tags", remote, `refs/tags/${tag}`]).trim()
	)
		throw new Error(`Remote tag ${tag} already exists`);
}

function defaultBranch(remote) {
	try {
		return capture("git", [
			"symbolic-ref",
			"--quiet",
			"--short",
			`refs/remotes/${remote}/HEAD`,
		])
			.trim()
			.slice(remote.length + 1);
	} catch {
		return "master";
	}
}

// Sets the version and commits only package.json, checking both steps.
function commitVersion(version, message, dryRun) {
	run("npm", ["pkg", "set", `version=${version}`], dryRun);
	if (!dryRun) {
		const changed = capture("git", [
			"status",
			"--porcelain",
			"--untracked-files=normal",
		])
			.split("\n")
			.filter(Boolean);
		if (changed.length !== 1 || changed[0].slice(3) !== "package.json")
			throw new Error("Version update changed unexpected files; stopping");
		if (
			JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version !==
			version
		)
			throw new Error("The requested package version was not set");
	}
	run("git", ["commit", "-a", `--message=${message}`], dryRun);
	if (!dryRun) {
		const committed = capture("git", [
			"show",
			"--format=",
			"--name-only",
			"HEAD",
		])
			.trim()
			.split("\n");
		if (committed.length !== 1 || committed[0] !== "package.json")
			throw new Error("The release commit changed unexpected files; stopping");
		if (capture("git", ["status", "--porcelain"]).trim())
			throw new Error("The release commit left unexpected worktree changes");
	}
}

function prepare({
	version,
	tag,
	message,
	remote,
	base,
	noPush,
	noPr,
	dryRun,
}) {
	requireCleanWorktree();
	const current = capture("git", [
		"symbolic-ref",
		"--quiet",
		"--short",
		"HEAD",
	]).trim();
	if (current !== base)
		throw new Error(`Prepare a release from ${base}, not ${current}`);
	const branch = `chore/release-${version.replace("~", "-")}`;
	if (
		succeeds("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])
	)
		throw new Error(`Local branch ${branch} already exists`);
	if (!noPush) {
		requireRemote(remote);
		capture("git", ["fetch", "--quiet", remote, base]);
		if (
			capture("git", ["rev-parse", "HEAD"]).trim() !==
			capture("git", ["rev-parse", `${remote}/${base}`]).trim()
		)
			throw new Error(
				`${base} is not the same as ${remote}/${base}; pull or push first`,
			);
		requireNoTag(tag, remote, true);
		if (
			capture("git", [
				"ls-remote",
				"--heads",
				remote,
				`refs/heads/${branch}`,
			]).trim()
		)
			throw new Error(`Remote branch ${branch} already exists`);
	}

	console.log(
		`${dryRun ? "Would prepare" : "Preparing"} ${version} on ${branch}` +
			(noPush ? " locally" : ` for a pull request into ${remote}/${base}`),
	);
	run("git", ["switch", "--create", branch], dryRun);
	commitVersion(version, message, dryRun);
	if (noPush) return;
	run("git", ["push", "--set-upstream", remote, branch], dryRun);
	const gh = !noPr && (dryRun || succeeds("gh", ["--version"]));
	if (gh)
		run(
			"gh",
			[
				"pr",
				"create",
				"--base",
				base,
				"--head",
				branch,
				"--title",
				message,
				"--body",
				`Sets the version to ${version}. Once merged, tag it with \`pnpm chore:release ${version} --tag\` to start the release workflow.`,
			],
			dryRun,
		);
	console.log(
		`\nNext: ${gh ? "merge the pull request" : `open a pull request from ${branch} into ${base} and merge it`},` +
			` then run: pnpm chore:release ${version} --tag`,
	);
}

// The commit on the remote's default branch that set the version: the newest commit to
// package.json that has the version while its first parent does not.
function releaseCommit(version, ref) {
	const commits = capture("git", [
		"log",
		"--format=%H",
		ref,
		"--",
		"package.json",
	])
		.split("\n")
		.filter(Boolean);
	for (const commit of commits) {
		if (versionAt(commit) !== version) continue;
		if (versionAt(`${commit}^`) !== version) return commit;
	}
	return null;
}

function tagMerged({ version, tag, remote, base, noPush, dryRun }) {
	requireRemote(remote);
	capture("git", ["fetch", "--quiet", remote, base]);
	const ref = `${remote}/${base}`;
	requireNoTag(tag, remote, !noPush);
	const commit = releaseCommit(version, ref);
	if (!commit)
		throw new Error(
			`No commit on ${ref} sets version ${version}; merge the release pull request first`,
		);
	console.log(
		`${dryRun ? "Would tag" : "Tagging"} ${commit.slice(0, 12)} on ${ref} as ${tag}` +
			(noPush ? " locally" : ` and push it to ${remote}`),
	);
	run("git", ["tag", tag, commit], dryRun);
	if (!noPush) run("git", ["push", remote, tag], dryRun);
}

function direct({ version, tag, message, remote, noPush, noTag, dryRun }) {
	requireCleanWorktree();
	const branch = capture("git", [
		"symbolic-ref",
		"--quiet",
		"--short",
		"HEAD",
	]).trim();
	if (!noTag) requireNoTag(tag, remote, false);
	if (!noPush) {
		requireRemote(remote);
		if (!noTag) requireNoTag(tag, remote, true);
	}
	console.log(
		`${dryRun ? "Would prepare" : "Preparing"} ${version} on ${branch}` +
			(noTag ? "" : ` (${tag})`) +
			(noPush ? " locally" : ` for push to ${remote}`),
	);
	commitVersion(version, message, dryRun);
	if (!noTag) run("git", ["tag", tag], dryRun);
	if (!noPush) {
		run("git", ["push", remote, branch], dryRun);
		if (!noTag) run("git", ["push", remote, tag], dryRun);
	}
}

function main() {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		console.log(usage);
		return;
	}
	const { version } = options;
	if (!/^[0-9]+\.[0-9]+\.[0-9]+(~[a-z0-9.]+)?$/.test(version))
		throw new Error(`Invalid release version: ${version}`);
	const release = {
		...options,
		tag: `v${version.replace("~", "-")}`,
		message: options.message ?? `chore: release ${version}`,
		base: options.base ?? defaultBranch(options.remote),
	};
	if (options.tag) return tagMerged(release);
	if (
		JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version ===
		version
	)
		throw new Error(`package.json already has version ${version}`);
	if (options.direct) return direct(release);
	return prepare(release);
}

try {
	main();
} catch (error) {
	console.error(`chore:release: ${error.message}`);
	process.exitCode = 1;
}
