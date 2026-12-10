// Runs inside a utility process and reports what the Node.js permission model allows.
const fs = require("node:fs");
const { join } = require("node:path");

const base = process.argv[2];
const results = {};
const probe = (name, fn) => {
	try {
		results[name] = String(fn());
	} catch (error) {
		results[name] = `denied (${error.code ?? error.message})`;
	}
};

probe("permission model", () => (process.permission ? "on" : "off"));
probe("read allowed dir", () =>
	fs.readFileSync(join(base, "allowed", "ok.txt"), "utf8").trim(),
);
probe("read other dir", () =>
	fs.readFileSync(join(base, "denied", "secret.txt"), "utf8").trim(),
);
probe(
	"write allowed dir",
	() => (fs.writeFileSync(join(base, "allowed", "w.txt"), "x"), "allowed"),
);
probe(
	"write other dir",
	() => (fs.writeFileSync(join(base, "denied", "w.txt"), "x"), "allowed"),
);
probe("child process", () =>
	require("node:child_process").execSync("echo allowed").toString().trim(),
);
probe(
	"worker thread",
	() => (
		new (require("node:worker_threads").Worker)("0", { eval: true }),
		"allowed"
	),
);
process.parentPort.postMessage(results);
