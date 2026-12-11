#!/usr/bin/env node
// Turns coverage/coverage-summary.json (from `pnpm test:coverage`) into a Markdown table per
// workspace package. Appends it to the job summary when the forge provides one
// (GITHUB_STEP_SUMMARY), and prints it either way; also when the threshold failed.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = join(import.meta.dirname, "..");
const file = join(root, "coverage", "coverage-summary.json");
// The tests failed before coverage was written: nothing to summarise.
if (!existsSync(file)) process.exit(0);
const summary = JSON.parse(readFileSync(file, "utf8"));
const metrics = ["lines", "statements", "functions", "branches"];

/** @type {Map<string, Record<string, { total: number; covered: number }>>} */
const byPackage = new Map();
for (const [path, entry] of Object.entries(summary)) {
	if (path === "total") continue;
	const [area, name] = relative(root, path).split(sep);
	const key = `${area}/${name}`;
	const sums =
		byPackage.get(key) ??
		Object.fromEntries(metrics.map((m) => [m, { total: 0, covered: 0 }]));
	for (const m of metrics) {
		sums[m].total += entry[m].total;
		sums[m].covered += entry[m].covered;
	}
	byPackage.set(key, sums);
}

const pct = ({ total, covered }) =>
	total === 0 ? "–" : `${((covered / total) * 100).toFixed(1)}%`;
const row = (label, sums) =>
	`| ${label} | ${metrics.map((m) => pct(sums[m])).join(" | ")} |`;

const lines = [
	"## Unit test coverage",
	"",
	`| Package | ${metrics.map((m) => m[0].toUpperCase() + m.slice(1)).join(" | ")} |`,
	`| --- | ${metrics.map(() => "---:").join(" | ")} |`,
	...[...byPackage.keys()].sort().map((k) => row(k, byPackage.get(k))),
	row("**Total**", summary.total),
	"",
];
const markdown = lines.join("\n");

process.stdout.write(markdown);
if (process.env.GITHUB_STEP_SUMMARY)
	appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
