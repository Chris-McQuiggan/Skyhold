#!/usr/bin/env node
// Dependency and licence report.
//
//   node scripts/licences.mjs            write LICENSES.json and check the register
//   node scripts/licences.mjs --check    fail if LICENSES.json is stale or the register is incomplete
//   node scripts/licences.mjs --summary  print the publication review table (Markdown)
//
// The register is docs/dependencies.yml (policy: docs/skyhold.md section 11). Only production
// dependencies are reported; dev tooling does not ship.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { format, resolveConfig } from "prettier";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const registerPath = join(root, "docs", "dependencies.yml");
const reportPath = join(root, "LICENSES.json");
const args = new Set(process.argv.slice(2));

const PERMISSIVE = new Set([
	"0BSD",
	"Apache-2.0",
	"BlueOak-1.0.0",
	"BSD-2-Clause",
	"BSD-3-Clause",
	"CC0-1.0",
	"ISC",
	"MIT",
	"MIT-0",
	"Python-2.0",
	"Unlicense",
	"Zlib",
]);
const WEAK_COPYLEFT = /^(MPL-|LGPL-|EPL-|CDDL-|CC-BY-SA-)/;
const STRONG_COPYLEFT = /^(GPL-|AGPL-)/;
const RANK = ["permissive", "weak-copyleft", "strong-copyleft", "unknown"];

/** Classify one SPDX identifier. */
function classifyId(id) {
	const bare = id.replace(/\+$/, "").split(" WITH ")[0].trim();
	if (PERMISSIVE.has(bare)) return "permissive";
	if (WEAK_COPYLEFT.test(bare)) return "weak-copyleft";
	if (STRONG_COPYLEFT.test(bare)) return "strong-copyleft";
	return "unknown";
}

/** Classify an SPDX expression: OR takes the most permissive option, AND the most restrictive. */
export function classify(expression) {
	const expr = String(expression ?? "")
		.replace(/[()]/g, " ")
		.trim();
	if (!expr) return "unknown";
	const alternatives = expr.split(/\s+OR\s+/).map((part) =>
		part
			.split(/\s+AND\s+/)
			.map(classifyId)
			.reduce((a, b) => (RANK.indexOf(a) > RANK.indexOf(b) ? a : b)),
	);
	return alternatives.reduce((a, b) =>
		RANK.indexOf(a) < RANK.indexOf(b) ? a : b,
	);
}

function pnpmJson(argv, cwd = root) {
	const out = execFileSync("pnpm", argv, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	});
	return out.trim() ? JSON.parse(out) : {};
}

function loadRegister() {
	const register = parse(readFileSync(registerPath, "utf8"));
	if (register?.schema_version !== 1 || !Array.isArray(register.components)) {
		throw new Error(
			`${relative(root, registerPath)} is not a schema_version 1 register`,
		);
	}
	return register;
}

/** Direct production dependencies of every workspace project, excluding workspace links. */
function directDependencies() {
	const projects = pnpmJson(["ls", "-r", "--prod", "--depth", "0", "--json"]);
	const direct = new Map();
	for (const project of projects) {
		const deps = { ...project.dependencies, ...project.optionalDependencies };
		for (const [name, info] of Object.entries(deps)) {
			const version = String(info.version ?? "");
			if (version.startsWith("link:") || version.startsWith("workspace:"))
				continue;
			const users = direct.get(name) ?? new Set();
			users.add(project.name);
			direct.set(name, users);
		}
	}
	return { projects, direct };
}

/** Production packages (direct and transitive) with their declared licences. */
function installedPackages(projects) {
	const packages = new Map();
	for (const project of projects) {
		const byLicence = pnpmJson(
			["licenses", "list", "--json", "--prod"],
			project.path,
		);
		for (const entries of Object.values(byLicence)) {
			for (const entry of entries) {
				if (!entry.paths?.some((p) => p.includes("node_modules"))) continue;
				for (const version of entry.versions ?? []) {
					packages.set(`${entry.name}@${version}`, {
						name: entry.name,
						version,
						licence: entry.license ?? "UNKNOWN",
					});
				}
			}
		}
	}
	return [...packages.values()];
}

function build() {
	const register = loadRegister();
	const npmEntries = new Map(
		register.components.filter((c) => c.kind === "npm").map((c) => [c.name, c]),
	);
	const reviewed = new Set(
		(register.reviewed_transitive ?? []).map((r) => r.name),
	);
	const { projects, direct } = directDependencies();
	const problems = [];

	for (const [name, users] of direct) {
		const entry = npmEntries.get(name);
		const where = [...users].join(", ");
		if (!entry)
			problems.push(
				`${name} (used by ${where}) is not in docs/dependencies.yml`,
			);
		else if (entry.status !== "approved")
			problems.push(
				`${name} (used by ${where}) has status "${entry.status}", not "approved"`,
			);
	}

	const packages = installedPackages(projects)
		.map((p) => ({
			...p,
			category: classify(p.licence),
			direct: direct.has(p.name),
		}))
		.sort(
			(a, b) =>
				a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
		);

	for (const p of packages) {
		if (
			p.category === "permissive" ||
			npmEntries.has(p.name) ||
			reviewed.has(p.name)
		)
			continue;
		problems.push(
			`${p.name}@${p.version} is licensed ${p.licence} (${p.category}) and is not reviewed in docs/dependencies.yml`,
		);
	}

	const totals = Object.fromEntries(
		RANK.map((c) => [c, packages.filter((p) => p.category === c).length]),
	);
	const report = {
		description:
			"Generated by scripts/licences.mjs from installed production dependencies. Do not edit.",
		register: "docs/dependencies.yml",
		totals,
		packages,
	};
	return { register, report, problems };
}

function summary(register) {
	const rows = register.components.map((c) =>
		[
			c.name,
			c.kind,
			c.status,
			c.scope.join(", "),
			c.licence,
			c.commercial,
			c.open_source,
			c.replacement ?? "",
		]
			.map((v) =>
				String(v)
					.replace(/\\/g, "\\\\")
					.replace(/\|/g, "\\|")
					.replace(/\s+/g, " "),
			)
			.join(" | "),
	);
	return [
		"| Component | Kind | Status | Scope | Licence | Commercial | Open source | Replacement |",
		"| --- | --- | --- | --- | --- | --- | --- | --- |",
		...rows.map((r) => `| ${r} |`),
	].join("\n");
}

if (import.meta.main) await main();

async function main() {
	const { register, report, problems } = build();
	const options =
		(await resolveConfig(reportPath, { editorconfig: true })) ?? {};
	const text = await format(JSON.stringify(report), {
		...options,
		filepath: reportPath,
	});

	if (args.has("--summary")) {
		console.log(summary(register));
	} else if (args.has("--check")) {
		if (!existsSync(reportPath) || readFileSync(reportPath, "utf8") !== text) {
			problems.push("LICENSES.json is out of date; run `pnpm deps:report`");
		}
	} else {
		writeFileSync(reportPath, text);
		console.log(
			`Wrote LICENSES.json (${report.packages.length} production packages).`,
		);
	}

	if (problems.length) {
		console.error(`Licence check failed:\n- ${problems.join("\n- ")}`);
		process.exit(1);
	}
}
