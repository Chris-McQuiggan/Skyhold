#!/usr/bin/env node
// Builds skyhold_<version>_<arch>.deb from a built checkout (ADR-026) with dpkg-deb. Run after
// `pnpm install && pnpm build` on a machine of the target architecture:
//
//   node scripts/package-deb.mjs [--out dist-deb] [--allow-missing-key]
//
// Layout: the built checkout in /opt/skyhold/app (as the source installer), the launchers
// /opt/skyhold/skyhold and /opt/skyhold/skyhold-system, kiosk-session in
// /usr/libexec/skyhold, the units in /usr/lib/systemd/system, the release public key in
// /usr/share/skyhold/release-key.pub, the licence in /usr/share/doc/skyhold/copyright, and
// /etc/skyhold/kiosk.env as a conffile. The control file declares the data versions this build
// reads (Skyhold-Data-Versions), which rollback checks (ADR-026 step 5).
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { enableFuse, FUSES } from "./electron-fuses.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : fallback;
};
const outDir = join(root, opt("--out", "dist-deb"));
const allowMissingKey = args.includes("--allow-missing-key");

const version = JSON.parse(
	readFileSync(join(root, "package.json"), "utf8"),
).version;
if (!/^[0-9]+\.[0-9]+\.[0-9]+(~[a-z0-9.]+)?$/.test(version ?? ""))
	throw new Error(
		`The root package.json version "${version}" is not a release version`,
	);
const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
if (!arch) throw new Error(`No package for ${process.arch}`);
for (const f of [
	"apps/shell/dist/main.mjs",
	"apps/shell/dist/snapshot-worker.mjs",
	"apps/ui/dist/index.html",
	"apps/admin/dist/index.html",
	"apps/system/dist/helper.mjs",
])
	if (!existsSync(join(root, f)))
		throw new Error(`Not built: ${f} is missing; run pnpm build`);
const keyFile = join(root, "packaging", "release-key.pub");
if (!existsSync(keyFile) && !allowMissingKey)
	throw new Error(
		"packaging/release-key.pub is missing: run scripts/release-keygen.mjs first",
	);

// The data versions this build reads, from the core itself.
const probe = join(root, "node_modules", ".cache", "skyhold-data-versions.mjs");
await build({
	stdin: {
		contents: 'export { DOCUMENT_VERSIONS } from "./src/core.ts";',
		resolveDir: join(root, "packages", "core"),
		loader: "ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	external: ["better-sqlite3"],
	outfile: probe,
	logLevel: "silent",
});
const { DOCUMENT_VERSIONS } = await import(pathToFileURL(probe).href);
const dataVersions = Object.entries(DOCUMENT_VERSIONS)
	.map(([k, v]) => `${k}=${v}`)
	.join(" ");

// Staged outside the checkout, which is copied into it.
const stage = join(
	mkdtempSync(join(tmpdir(), "skyhold-deb-")),
	`skyhold_${version}_${arch}`,
);
mkdirSync(outDir, { recursive: true });
const at = (p) => join(stage, p);
const write = (p, text, mode = 0o644) => {
	mkdirSync(dirname(at(p)), { recursive: true });
	writeFileSync(at(p), text);
	chmodSync(at(p), mode);
};

// The application: the built checkout, without what only development needs.
const EXCLUDE = new Set([
	".git",
	"dist-deb",
	"test-results",
	"playwright-report",
	".github",
	"docs",
]);
cpSync(root, at("opt/skyhold/app"), {
	recursive: true,
	verbatimSymlinks: true,
	filter: (src) => {
		const rel = relative(root, src);
		const first = rel.split("/")[0];
		return (
			!EXCLUDE.has(first) &&
			!rel.endsWith(".map") &&
			!rel.includes("node_modules/.cache")
		);
	},
});
// Web widget cookies are encrypted where a desktop keyring exists (ADR-014). Only the staged copy
// of Electron is changed. RunAsNode stays on: skyhold-system needs it.
const electron = realpathSync(
	at("opt/skyhold/app/apps/shell/node_modules/electron/dist/electron"),
);
if (!electron.startsWith(`${realpathSync(stage)}/`))
	throw new Error("The staged Electron is outside the package");
enableFuse(electron, FUSES.cookieEncryption);

// The shell reports this version (app.getVersion()).
const shellPkg = at("opt/skyhold/app/apps/shell/package.json");
writeFileSync(
	shellPkg,
	JSON.stringify(
		{ ...JSON.parse(readFileSync(shellPkg, "utf8")), version },
		null,
		"\t",
	) + "\n",
);

write(
	"opt/skyhold/skyhold",
	`#!/bin/sh
# Skyhold launcher: runs the shell with its own Electron.
APP=/opt/skyhold/app/apps/shell
ELECTRON="$(readlink -f "$APP/node_modules/electron/dist/electron")"
export SKYHOLD_DATA_DIR="\${SKYHOLD_DATA_DIR:-/var/lib/skyhold/data}"
unset ELECTRON_RUN_AS_NODE
exec "$ELECTRON" "$APP" "$@"
`,
	0o755,
);
write(
	"opt/skyhold/skyhold-system",
	`#!/bin/sh
# skyhold-system launcher (ADR-032): the bundled helper, run by Electron as Node.js.
APP=/opt/skyhold/app
ELECTRON="$(readlink -f "$APP/apps/shell/node_modules/electron/dist/electron")"
export ELECTRON_RUN_AS_NODE=1
exec "$ELECTRON" "$APP/apps/system/dist/helper.mjs" "$@"
`,
	0o755,
);
const deploy = (f) => readFileSync(join(root, "apps/shell/deploy", f), "utf8");
write("usr/libexec/skyhold/kiosk-session", deploy("kiosk-session"), 0o755);
write(
	"usr/lib/systemd/system/skyhold-kiosk.service",
	deploy("skyhold-kiosk.service").replaceAll(
		"/usr/local/libexec/skyhold/kiosk-session",
		"/usr/libexec/skyhold/kiosk-session",
	),
);
for (const f of ["skyhold-system.socket", "skyhold-system.service"])
	write(
		`usr/lib/systemd/system/${f}`,
		readFileSync(join(root, "apps/system/deploy", f), "utf8"),
	);
if (existsSync(keyFile))
	write("usr/share/skyhold/release-key.pub", readFileSync(keyFile, "utf8"));
// Host setup (ADR-026). kiosk.env is not a conffile: skyhold-setup creates it and the
// admin remote changes it, which dpkg would otherwise ask about at every upgrade.
const host = (f) => readFileSync(join(root, "packaging/host", f), "utf8");
write("usr/sbin/skyhold-setup", host("skyhold-setup"), 0o755);
write("usr/libexec/skyhold/skyhold-firewall", host("skyhold-firewall"), 0o755);
write("usr/libexec/skyhold/skyhold-ports.mjs", host("skyhold-ports.mjs"));
for (const f of [
	"skyhold-setup.service",
	"skyhold-firewall.service",
	"skyhold-firewall-reload.service",
	"skyhold-firewall.path",
])
	write(`usr/lib/systemd/system/${f}`, host(f));
for (const d of ["logind", "sleep", "journald"])
	write(`usr/lib/systemd/${d}.conf.d/10-skyhold.conf`, host(`${d}.conf`));
write("usr/share/skyhold/examples/setup.conf", host("setup.conf"));
// The hub's voice satellite (ADR-048): its setup only. Nothing of it runs until an administrator
// installs one, which the helper then fetches as a user of its own.
const satellite = (f) =>
	readFileSync(join(root, "packaging/satellite", f), "utf8");
write(
	"usr/libexec/skyhold/skyhold-satellite-install",
	satellite("skyhold-satellite-install"),
	0o755,
);
for (const f of ["sound.conf", "sound-door.conf", "firewall.nft"])
	write(`usr/share/skyhold/satellite/${f}`, satellite(f));
for (const f of [
	"skyhold-satellite.service",
	"skyhold-satellite-sound.service",
	"skyhold-satellite-firewall.service",
	"skyhold-satellite-install@.service",
	"skyhold-satellite-panel.socket",
	"skyhold-satellite-panel.service",
])
	write(`usr/lib/systemd/system/${f}`, satellite(f));
write(
	"usr/share/doc/skyhold/copyright",
	readFileSync(join(root, "packaging/debian/copyright"), "utf8"),
);
for (const [name, src] of [
	["kiosk.env", "kiosk.example.env"],
	["secrets.env", "secrets.example.env"],
	["config.jsonc", "config.example.jsonc"],
])
	write(`usr/share/skyhold/examples/${name}`, deploy(src));

const installedKb = Number(
	execFileSync("du", ["-sk", stage], { encoding: "utf8" }).split("\t")[0],
);
write(
	"DEBIAN/control",
	`Package: skyhold
Version: ${version}
Architecture: ${arch}
Maintainer: Skyhold <noreply@users.noreply.github.com>
Installed-Size: ${installedKb}
Section: misc
Priority: optional
Depends: systemd, debconf, openssl, passwd, sway, libgtk-3-0t64, libnss3, libgbm1, libasound2t64, libpulse0, libxss1, libxkbcommon0, libgl1, libegl1, fonts-dejavu-core, pipewire, pipewire-pulse, pipewire-bin, wireplumber, mesa-va-drivers, nftables, iproute2, util-linux
Recommends: unattended-upgrades, openssh-server${arch === "amd64" ? ", intel-media-va-driver" : ""}
Suggests: wlr-randr, grim, libinput-tools, vainfo
Skyhold-Data-Versions: ${dataVersions}
Description: Skyhold household dashboard
 A local-first, touch-driven household dashboard for a large shared display, run as a
 kiosk under sway.
`,
);
write(
	"DEBIAN/templates",
	readFileSync(join(root, "packaging/debian/templates"), "utf8"),
);
for (const f of ["config", "preinst", "postinst", "prerm", "postrm"])
	write(
		`DEBIAN/${f}`,
		readFileSync(join(root, "packaging/debian", f), "utf8"),
		0o755,
	);

const deb = join(outDir, `skyhold_${version}_${arch}.deb`);
execFileSync(
	"dpkg-deb",
	["--root-owner-group", "-Zxz", "--build", stage, deb],
	{
		stdio: "inherit",
	},
);
rmSync(dirname(stage), { recursive: true, force: true });
console.log(`Built ${relative(root, deb)} (data versions: ${dataVersions})`);
