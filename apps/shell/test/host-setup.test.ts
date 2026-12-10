import { execFileSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const repo = join(import.meta.dirname, "../../..");
const script = (f: string) => join(repo, "packaging/host", f);
const linux = process.platform === "linux";

/** A made-up machine: a directory in place of /, and stand-ins for the commands that change one. */
function machine() {
	const root = mkdtempSync(join(tmpdir(), "sky-host-"));
	const bin = join(root, "bin");
	const at = (p: string) => join(root, p);
	const write = (p: string, text: string, mode = 0o644) => {
		mkdirSync(dirname(at(p)), { recursive: true });
		writeFileSync(at(p), text);
		chmodSync(at(p), mode);
	};
	const read = (p: string) => readFileSync(at(p), "utf8");
	const stub = (name: string, body = "") =>
		write(
			`bin/${name}`,
			`#!/bin/bash\necho "${name} $*" >>"${root}/calls"\n${body}\n`,
			0o755,
		);
	mkdirSync(bin);
	const examples = "usr/share/skyhold/examples";
	mkdirSync(at(examples), { recursive: true });
	for (const [name, src] of [
		["kiosk.env", "apps/shell/deploy/kiosk.example.env"],
		["secrets.env", "apps/shell/deploy/secrets.example.env"],
		["config.jsonc", "apps/shell/deploy/config.example.jsonc"],
		["setup.conf", "packaging/host/setup.conf"],
	] as const)
		cpSync(join(repo, src), at(`${examples}/${name}`));
	for (const d of ["etc/apt/apt.conf.d", "etc/ssh", "run/systemd/system"])
		mkdirSync(at(d), { recursive: true });
	for (const c of ["systemctl", "dconf", "nft", "sshd"]) stub(c);
	stub("systemd-creds", 'cat >/dev/null; echo sealed >"${@: -1}"');
	stub(
		"openssl",
		'for a in "$@"; do case "$p" in -keyout|-out) echo pem >"$a";; esac; p="$a"; done',
	);
	stub("hostname", '[ "$1" = -I ] && echo 192.168.1.5 || echo kitchen');
	stub(
		"getent",
		'case "$1 $2" in "group sudo") echo "sudo:x:27:alex";; "passwd alex") echo "alex:x:1000:1000::/home/alex:/bin/bash";; esac',
	);
	stub("ss");
	stub("journalctl");
	stub("loginctl");
	const run = (env: Record<string, string> = {}) => {
		writeFileSync(at("calls"), "");
		return execFileSync("bash", [script("skyhold-setup")], {
			encoding: "utf8",
			env: {
				...process.env,
				...env,
				SKYHOLD_SETUP_ROOT: root,
				PATH: `${bin}:${process.env.PATH}`,
			},
		});
	};
	const screen = (name: string, status: string) =>
		write(`sys/class/drm/card1-${name}/status`, `${status}\n`);
	const key = () => write("home/alex/.ssh/authorized_keys", "ssh-ed25519 x");
	return {
		root,
		at,
		write,
		read,
		stub,
		run,
		screen,
		key,
		calls: () => read("calls"),
	};
}
const SSH = "etc/ssh/sshd_config.d/10-skyhold.conf";
const ENV = "etc/skyhold/kiosk.env";

describe.runIf(linux)("host setup (ADR-026)", () => {
	it("sets up a new machine with nothing left to do but what cannot be known", () => {
		const m = machine();
		m.screen("eDP-1", "connected");
		m.screen("HDMI-A-1", "connected");
		m.write("sys/class/drm/card1/device/boot_vga", "1\n");
		m.key();
		const report = m.run();
		expect(m.read(ENV)).toMatch(/^SKYHOLD_OUTPUT=HDMI-A-1$/m);
		expect(m.read(ENV)).toMatch(/^WLR_DRM_DEVICES=\/dev\/dri\/card1$/m);
		expect(m.read(ENV)).toMatch(/^SKYHOLD_TRANSFORM=normal$/m);
		expect(statSync(m.at("etc/skyhold/secrets.env")).mode & 0o777).toBe(0o600);
		expect(statSync(m.at("etc/skyhold/admin-tls/key.pem")).mode & 0o777).toBe(
			0o640,
		);
		expect(m.read(SSH)).toContain("AllowUsers alex@10.0.0.0/8");
		expect(m.calls()).toContain("systemctl enable skyhold-kiosk.service");
		expect(m.calls()).toContain("start skyhold-kiosk.service");
		expect(report.match(/^ {2}\d+\./gm)).toHaveLength(1);
		expect(report).toContain("sudo dpkg-reconfigure skyhold");
	});

	it("never pins a display that is not a real connector", () => {
		const m = machine();
		for (const name of ["Unknown-1", "Virtual-1", "Writeback-1"])
			m.screen(name, "connected");
		expect(m.run()).toContain("Connect the panel");
		expect(m.read(ENV)).not.toMatch(/^SKYHOLD_OUTPUT=/m);
	});

	it("changes nothing when it runs again", () => {
		const m = machine();
		m.screen("HDMI-A-1", "connected");
		m.key();
		m.run();
		const files = [
			ENV,
			SSH,
			"etc/skyhold/setup.conf",
			"etc/credstore.encrypted/skyhold.credkey",
			"etc/skyhold/admin-tls/key.pem",
			"var/lib/skyhold/data/config.jsonc",
		];
		const before = files.map((f) => m.read(f));
		m.stub("systemd-creds", 'echo other >"${@: -1}"');
		m.stub("openssl", "exit 1");
		m.run();
		expect(files.map((f) => m.read(f))).toEqual(before);
		// The boot session is the administrator's from now on, and a running hub is not started again.
		expect(m.calls()).not.toMatch(/(enable|start) skyhold-kiosk/);
	});

	it("keeps every setting and file the administrator chose", () => {
		const m = machine();
		m.screen("HDMI-A-1", "connected");
		m.key();
		m.write(
			ENV,
			"SKYHOLD_OUTPUT=DP-9\nSKYHOLD_TRANSFORM=270\nSKYHOLD_EXIT_KEY=\n",
		);
		m.write(
			"etc/skyhold/secrets.env",
			'SKYHOLD_ADMIN_PASSWORD="mine"\n',
			0o644,
		);
		m.write("var/lib/skyhold/data/config.jsonc", "{}");
		m.write(SSH, "# my own\n");
		const report = m.run();
		expect(m.read(ENV)).toBe(
			"SKYHOLD_OUTPUT=DP-9\nSKYHOLD_TRANSFORM=270\nSKYHOLD_EXIT_KEY=\n",
		);
		expect(m.read("etc/skyhold/secrets.env")).toContain("mine");
		expect(statSync(m.at("etc/skyhold/secrets.env")).mode & 0o777).toBe(0o600);
		expect(m.read("var/lib/skyhold/data/config.jsonc")).toBe("{}");
		expect(m.read(SSH)).toBe("# my own\n");
		expect(report).toContain("Kept as they are");
		expect(report).toContain("Nothing is left for you to do");
	});

	it("leaves a file it wrote alone once someone has changed it", () => {
		const m = machine();
		m.key();
		m.run();
		m.write(SSH, "# changed by hand\n");
		expect(m.run()).toContain("SSH settings, changed since");
		expect(m.read(SSH)).toBe("# changed by hand\n");
	});

	it("never locks anyone out of SSH", () => {
		const noKey = machine();
		expect(noKey.run()).toContain("no administrator has an SSH key");
		expect(existsSync(noKey.at(SSH))).toBe(false);

		const remote = machine();
		remote.key();
		remote.stub("ss", "echo '0 0 192.168.1.5:22 203.0.113.9:50000'");
		expect(remote.run()).toContain("connected from outside the LAN");
		expect(existsSync(remote.at(SSH))).toBe(false);
		expect(
			existsSync(remote.at("var/lib/skyhold-system/setup/ssh-lan-only")),
		).toBe(false);

		const password = machine();
		password.key();
		password.stub("journalctl", "echo 'Accepted password for alex'");
		expect(password.run()).toContain("signed in with a password");
		expect(existsSync(password.at(SSH))).toBe(false);
		// Told to, it does.
		password.write("etc/skyhold/setup.conf", "SKYHOLD_SETUP_SSH=yes\n");
		password.run();
		expect(existsSync(password.at(SSH))).toBe(true);

		const invalid = machine();
		invalid.key();
		const local = machine();
		local.key();
		for (const peer of [
			"192.168.1.9:5",
			"[fe80::1%eth0]:5",
			"[::ffff:10.0.0.2]:5",
			"172.31.0.1:5",
		]) {
			local.stub("ss", `echo '0 0 x:22 ${peer}'`);
			local.run();
		}
		expect(existsSync(local.at(SSH))).toBe(true);
	});

	it("undoes its own SSH settings when they are turned off, and not anyone else's", () => {
		const m = machine();
		m.key();
		m.run();
		m.write("etc/skyhold/setup.conf", "SKYHOLD_SETUP_SSH=no\n");
		m.run();
		expect(existsSync(m.at(SSH))).toBe(false);
		m.write(SSH, "# mine\n");
		m.run();
		expect(m.read(SSH)).toBe("# mine\n");
	});

	it("never boots to a black screen: the desktop stays until the hub can run", () => {
		for (const broken of [
			"SKYHOLD_SETUP_TEST_APP",
			"SKYHOLD_SETUP_TEST_SWAY",
		]) {
			const m = machine();
			m.write("usr/lib/systemd/system/gdm3.service", "");
			symlinkSync(
				"/usr/lib/systemd/system/gdm3.service",
				m.at(
					"etc/systemd/system/display-manager.service".replace(
						"etc/systemd/system/",
						"etc/",
					),
				),
			);
			const report = m.run({ [broken]: "1" });
			expect(m.calls()).not.toContain("enable skyhold-kiosk.service");
			expect(m.calls()).not.toContain("disable gdm3");
			expect(report).toContain("YOU NEED TO");
			// Put right, the next run finishes.
			m.run();
			expect(m.calls()).toContain("enable skyhold-kiosk.service");
		}
	});

	it("turns off whichever sign-in screen there is, and remembers it for removal", () => {
		const m = machine();
		mkdirSync(m.at("etc/systemd/system"), { recursive: true });
		symlinkSync(
			"/usr/lib/systemd/system/lightdm.service",
			m.at("etc/systemd/system/display-manager.service"),
		);
		m.run();
		expect(m.calls()).toContain("systemctl disable lightdm.service");
		expect(m.read("var/lib/skyhold-system/setup/display-manager")).toBe(
			"lightdm.service\n",
		);
	});

	it("does not end the session of someone at the machine, and says to restart", () => {
		const m = machine();
		m.stub(
			"loginctl",
			'[ "$1" = list-sessions ] && echo "3 1000 alex seat0" || printf "Name=alex\\nSeat=seat0\\nClass=user\\n"',
		);
		expect(m.run()).toContain("sudo reboot");
		expect(m.calls()).toContain("enable skyhold-kiosk.service");
		expect(m.calls()).not.toContain("start skyhold-kiosk.service");
		// The sign-in screen itself is not someone.
		const greeter = machine();
		greeter.stub(
			"loginctl",
			'[ "$1" = list-sessions ] && echo "1 110 gdm seat0" || printf "Name=gdm\\nSeat=seat0\\nClass=greeter\\n"',
		);
		greeter.run();
		expect(greeter.calls()).toContain("start skyhold-kiosk.service");
	});

	it("does nothing to a part that is turned off", () => {
		const m = machine();
		m.key();
		m.write(
			"etc/skyhold/setup.conf",
			["KIOSK", "FIREWALL", "SSH", "UPDATES", "DESKTOP"]
				.map((p) => `SKYHOLD_SETUP_${p}=no`)
				.join("\n"),
		);
		m.run();
		expect(m.calls()).not.toMatch(/enable skyhold-(kiosk|firewall)/);
		expect(m.calls()).not.toContain("dconf");
		expect(existsSync(m.at(SSH))).toBe(false);
		expect(existsSync(m.at("etc/apt/apt.conf.d/21skyhold-auto-upgrades"))).toBe(
			false,
		);
	});

	it("never leaves half a credential key, and says what to do", () => {
		const m = machine();
		m.stub("systemd-creds", 'echo part >"${@: -1}"; exit 1');
		expect(m.run()).toContain("systemd-creds could not make a key");
		expect(existsSync(m.at("etc/credstore.encrypted/skyhold.credkey"))).toBe(
			false,
		);
		expect(
			existsSync(m.at("etc/credstore.encrypted/skyhold.credkey.new")),
		).toBe(false);
	});
});

describe.runIf(linux)("the firewall follows config.jsonc", () => {
	const print = (config?: string) => {
		const m = machine();
		if (config) m.write("var/lib/skyhold/data/config.jsonc", config);
		return execFileSync("bash", [script("skyhold-firewall"), "--print"], {
			encoding: "utf8",
			env: {
				...process.env,
				SKYHOLD_SETUP_ROOT: m.root,
				SKYHOLD_FIREWALL_NODE: process.execPath,
			},
		});
	};

	it("uses the ports and sender networks in use, or the defaults", () => {
		expect(print()).toMatch(/dport 8443[\s\S]*dport 49494/);
		expect(print("not json")).toContain("dport 8443");
		const set = print(
			'{ /* c */ "admin": { "port": 9443, }, "plugins": [{"plugin":"dlna","settings":{"port":50000,"senderSubnets":["192.168.10.0/24"]}}] }',
		);
		expect(set).toContain("dport 9443");
		expect(set).toContain("dport 50000");
		expect(set).toContain("192.168.10.0/24");
		expect(set).not.toContain("dport 22");
	});

	it("takes nothing from it but ports and IPv4 networks", () => {
		const bad = print(
			JSON.stringify({
				admin: { port: 22 },
				plugins: [
					{
						plugin: "dlna",
						settings: {
							port: "1; flush ruleset",
							senderSubnets: ["1.2.3.4 }; flush ruleset", "::/0", "a/8", 5],
						},
					},
				],
			}),
		);
		expect(bad).toContain("dport 8443");
		expect(bad).toContain("dport 49494");
		expect(bad).not.toContain("flush");
		expect(bad).not.toContain("::/0");
	});

	it("only ever replaces its own table", () => {
		expect(print()).not.toContain("flush");
		expect(print().match(/^table .*/gm)).toEqual([
			"table inet skyhold",
			"table inet skyhold {",
		]);
	});

	it("reads the example configuration as the hub does", () => {
		expect(
			print(
				readFileSync(
					join(repo, "apps/shell/deploy/config.example.jsonc"),
					"utf8",
				),
			),
		).toContain("dport 49494");
	});
});
