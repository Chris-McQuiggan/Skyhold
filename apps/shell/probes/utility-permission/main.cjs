// Probe for ADR-012: does an Electron utilityProcess honour the Node.js permission model?
// Run: node apps/shell/probes/utility-permission/run.mjs
const { app, utilityProcess } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "sky-permission-"));
for (const dir of ["allowed", "denied"]) fs.mkdirSync(path.join(base, dir));
fs.writeFileSync(path.join(base, "allowed", "ok.txt"), "allowed");
fs.writeFileSync(path.join(base, "denied", "secret.txt"), "allowed");
const flags = [
	"--permission",
	`--allow-fs-read=${__dirname}`,
	`--allow-fs-read=${path.join(base, "allowed")}`,
	`--allow-fs-write=${path.join(base, "allowed")}`,
];

function run(label, options) {
	return new Promise((resolve) => {
		const child = utilityProcess.fork(
			path.join(__dirname, "child.cjs"),
			[base],
			{ serviceName: "probe", ...options },
		);
		child.once("message", (results) => {
			console.log(`\n${label}`);
			for (const [k, v] of Object.entries(results))
				console.log(`  ${k.padEnd(18)} ${v}`);
			resolve();
		});
		child.once("exit", (code) =>
			code ? (console.log(`\n${label}: exited ${code}`), resolve()) : undefined,
		);
	});
}

app.whenReady().then(async () => {
	console.log(
		`Electron ${process.versions.electron}, Node.js ${process.versions.node}`,
	);
	await run("No flags", {});
	await run("Flags in execArgv", { execArgv: flags });
	await run("Flags in NODE_OPTIONS", {
		env: { ...process.env, NODE_OPTIONS: flags.join(" ") },
	});
	fs.rmSync(base, { recursive: true, force: true });
	app.quit();
});
