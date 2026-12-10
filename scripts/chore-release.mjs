#!/usr/bin/env node
// Bumps the root package version, commits it, tags it and pushes the branch and tag.
//
//   pnpm chore:release 1.0.0 [--dry-run] [--no-push] [--no-tag]
//     [--remote origin] [--message "chore: release 1.0.0"]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const usage = `Usage: pnpm chore:release <version> [options]

Options:
  --dry-run          Check preconditions and print the actions without changing anything
  --no-push          Leave the commit and tag local
  --no-tag           Do not create or push a release tag
  --remote <name>    Push to this Git remote (default: origin)
  --message <text>   Use this commit message (default: chore: release <version>)
  --help             Show this help

Versions use the package format, for example 1.0.0 or 1.0.0~rc1. Release candidate
tags replace '~' with '-', for example v1.0.0-rc1. Start with a clean worktree.`;

function parseArgs(args) {
	const options = {
		dryRun: false,
		noPush: false,
		noTag: false,
		remote: "origin",
		message: null,
	};
	const positional = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") continue;
		switch (arg) {
			case "--dry-run":
				options.dryRun = true;
				break;
			case "--no-push":
				options.noPush = true;
				break;
			case "--no-tag":
				options.noTag = true;
				break;
			case "--remote":
			case "--message": {
				const value = args[++i];
				if (!value || value.startsWith("--"))
					throw new Error(`${arg} needs a value`);
				if (arg === "--remote") options.remote = value;
				else options.message = value;
				break;
			}
			case "--help":
				return { ...options, help: true, version: null };
			default:
				if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
				positional.push(arg);
		}
	}
	if (positional.length !== 1)
		throw new Error("Provide exactly one version.\n\n" + usage);
	return { ...options, help: false, version: positional[0] };
}

function capture(command, args) {
	return execFileSync(command, args, {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
}

function run(command, args, dryRun) {
	if (dryRun) {
		console.log(`$ ${[command, ...args].join(" ")}`);
		return;
	}
	execFileSync(command, args, { cwd: root, stdio: "inherit" });
}

function localTagExists(tag) {
	try {
		capture("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tag}`]);
		return true;
	} catch (error) {
		if (error.status === 1) return false;
		throw error;
	}
}

function main() {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		console.log(usage);
		return;
	}
	const { version, noPush, noTag, remote, dryRun } = options;
	if (!/^[0-9]+\.[0-9]+\.[0-9]+(~[a-z0-9.]+)?$/.test(version))
		throw new Error(`Invalid release version: ${version}`);

	const packagePath = join(root, "package.json");
	const manifest = JSON.parse(readFileSync(packagePath, "utf8"));
	if (manifest.version === version)
		throw new Error(`package.json already has version ${version}`);
	if (
		capture("git", ["status", "--porcelain", "--untracked-files=normal"]).trim()
	)
		throw new Error("The worktree must be clean before preparing a release");

	const branch = capture("git", [
		"symbolic-ref",
		"--quiet",
		"--short",
		"HEAD",
	]).trim();
	const tag = `v${version.replace("~", "-")}`;
	const message = options.message ?? `chore: release ${version}`;
	if (!noTag && localTagExists(tag))
		throw new Error(`Local tag ${tag} already exists`);
	if (!noPush) {
		const remotes = capture("git", ["remote"]).split("\n").filter(Boolean);
		if (!remotes.includes(remote))
			throw new Error(`No Git remote named ${remote}`);
		if (!noTag) {
			const remoteTag = capture("git", [
				"ls-remote",
				"--tags",
				remote,
				`refs/tags/${tag}`,
			]).trim();
			if (remoteTag) throw new Error(`Remote tag ${tag} already exists`);
		}
	}

	console.log(
		`${dryRun ? "Would prepare" : "Preparing"} ${version} on ${branch}` +
			(noTag ? "" : ` (${tag})`) +
			(noPush ? " locally" : ` for push to ${remote}`),
	);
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
		const updated = JSON.parse(readFileSync(packagePath, "utf8"));
		if (updated.version !== version)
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
	if (!noTag) run("git", ["tag", tag], dryRun);
	if (!noPush) {
		run("git", ["push", remote, branch], dryRun);
		if (!noTag) run("git", ["push", remote, tag], dryRun);
	}
}

try {
	main();
} catch (error) {
	console.error(`chore:release: ${error.message}`);
	process.exitCode = 1;
}
