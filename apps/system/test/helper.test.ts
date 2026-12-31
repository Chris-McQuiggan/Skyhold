import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHelper, type Runner } from "../src/operations";
import { createHelperServer } from "../src/server";
import { parseSums, signatureValid } from "../src/verify";

const keys = generateKeyPairSync("ed25519");
const publicPem = keys.publicKey
	.export({ type: "spki", format: "pem" })
	.toString();
const other = generateKeyPairSync("ed25519");

let root: string;
let calls: string[][];
let installed: string | null;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "sky-helper-"));
	mkdirSync(join(root, "incoming"));
	writeFileSync(join(root, "key.pub"), publicPem);
	calls = [];
	installed = "1.0.0";
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A fake system: dpkg knows the installed version; apt-get "installs" by recording it. */
const run: Runner = async (command, args) => {
	calls.push([command, ...args]);
	if (command === "dpkg-query")
		return installed
			? { code: 0, stdout: installed, stderr: "" }
			: { code: 1, stdout: "", stderr: "not installed" };
	if (command === "dpkg") {
		const [, a, , b] = args;
		const cmp = a!.localeCompare(b!, undefined, { numeric: true });
		return { code: cmp > 0 ? 0 : 1, stdout: "", stderr: "" };
	}
	if (command === "apt-get") {
		const deb = args.at(-1)!;
		installed = /skyhold_([^_]+)_/.exec(deb)![1]!;
		return { code: 0, stdout: "", stderr: "" };
	}
	if (command === "journalctl")
		return {
			code: 0,
			stdout: [
				JSON.stringify({
					__REALTIME_TIMESTAMP: "1795650000000000",
					_SYSTEMD_UNIT: "skyhold-kiosk.service",
					MESSAGE: "hello",
				}),
				JSON.stringify({
					__REALTIME_TIMESTAMP: "1795650001000000",
					_SYSTEMD_UNIT: "skyhold-system.service",
					MESSAGE: [104, 105],
				}),
			].join("\n"),
			stderr: "",
		};
	return { code: 0, stdout: "", stderr: "" };
};

function release(
	version: string,
	options: { key?: typeof keys; tamper?: boolean } = {},
) {
	const dir = join(root, "incoming", version);
	mkdirSync(dir, { recursive: true });
	const deb = `skyhold_${version}_amd64.deb`;
	const body = Buffer.from(`package ${version}`);
	writeFileSync(join(dir, deb), options.tamper ? Buffer.from("evil") : body);
	const sums = `${createHash("sha256").update(body).digest("hex")}  ${deb}\n`;
	writeFileSync(join(dir, "SHA256SUMS"), sums);
	writeFileSync(
		join(dir, "SHA256SUMS.sig"),
		sign(null, Buffer.from(sums), (options.key ?? keys).privateKey),
	);
}

const helper = () =>
	createHelper({
		run,
		arch: "amd64",
		paths: {
			incoming: join(root, "incoming"),
			store: join(root, "store"),
			publicKey: join(root, "key.pub"),
			kioskEnv: join(root, "kiosk.env"),
			drm: join(root, "drm"),
			satelliteHome: join(root, "satellite"),
			satelliteEnv: join(root, "satellite.env"),
		},
		now: () => 42,
	});

describe("release verification", () => {
	it("parses sums and checks Ed25519 signatures", () => {
		const sums = Buffer.from("a".repeat(64) + "  skyhold_1.0.0_amd64.deb\n");
		expect(parseSums(sums.toString()).get("skyhold_1.0.0_amd64.deb")).toBe(
			"a".repeat(64),
		);
		const sig = sign(null, sums, keys.privateKey);
		expect(signatureValid(sums, sig, publicPem)).toBe(true);
		expect(signatureValid(Buffer.from("other"), sig, publicPem)).toBe(false);
		expect(
			signatureValid(sums, sign(null, sums, other.privateKey), publicPem),
		).toBe(false);
		expect(signatureValid(sums, sig, "not a key")).toBe(false);
	});
});

describe("update.install and update.rollback", () => {
	it("installs a newer, correctly signed release, then rolls back", async () => {
		release("1.1.0");
		const h = helper();
		expect(
			await h({ op: "update.install", args: { version: "1.1.0" } }),
		).toEqual({
			ok: true,
			result: { installed: "1.1.0" },
		});
		const apt = calls.find((c) => c[0] === "apt-get")!;
		// It installs its own root-only copy, never the hub's file.
		expect(apt.at(-1)).toBe(
			join(root, "store", "packages", "1.1.0", "skyhold_1.1.0_amd64.deb"),
		);
		expect(apt).toContain("--no-remove");
		expect(apt).not.toContain("--allow-downgrades");
		const status = (await h({ op: "update.status" })) as {
			result: Record<string, unknown>;
		};
		expect(status.result).toMatchObject({
			installed: "1.1.0",
			previous: "1.0.0",
			installedVersion: "1.1.0",
			last: { op: "update.install", version: "1.1.0", ok: true },
		});

		// No earlier package was kept for 1.0.0 here (installed before the helper), so rollback
		// needs a kept copy: install 1.2.0, then roll back to 1.1.0.
		release("1.2.0");
		await h({ op: "update.install", args: { version: "1.2.0" } });
		expect(readdirSync(join(root, "store", "packages")).sort()).toEqual([
			"1.1.0",
			"1.2.0",
		]);
		expect(await h({ op: "update.rollback" })).toEqual({
			ok: true,
			result: { installed: "1.1.0" },
		});
		expect(calls.filter((c) => c[0] === "apt-get").at(-1)).toContain(
			"--allow-downgrades",
		);
		expect(await h({ op: "update.rollback" })).toMatchObject({
			ok: false,
			code: "no-previous",
		});
	});

	it("refuses versions that are not newer, bad signatures, tampered packages and links", async () => {
		const h = helper();
		release("1.0.0");
		expect(
			await h({ op: "update.install", args: { version: "1.0.0" } }),
		).toMatchObject({
			code: "not-newer",
		});
		release("2.0.0", { key: other });
		expect(
			await h({ op: "update.install", args: { version: "2.0.0" } }),
		).toMatchObject({
			code: "verify-signature",
		});
		release("2.0.1", { tamper: true });
		expect(
			await h({ op: "update.install", args: { version: "2.0.1" } }),
		).toMatchObject({
			code: "verify-hash",
		});
		mkdirSync(join(root, "incoming", "2.0.2"));
		symlinkSync(
			"/etc/shadow",
			join(root, "incoming", "2.0.2", "skyhold_2.0.2_amd64.deb"),
		);
		expect(
			await h({ op: "update.install", args: { version: "2.0.2" } }),
		).toMatchObject({
			code: "invalid-release",
		});
		expect(
			await h({ op: "update.install", args: { version: "3.0.0" } }),
		).toMatchObject({
			code: "not-downloaded",
		});
		expect(
			await h({ op: "update.install", args: { version: "../../etc" } }),
		).toMatchObject({
			code: "invalid-args",
		});
		expect(calls.some((c) => c[0] === "apt-get")).toBe(false);
		const status = (await h({ op: "update.status" })) as {
			result: { last: { ok: boolean } };
		};
		expect(status.result.last.ok).toBe(false);
	});
});

describe("other operations", () => {
	it("reads the journal of the two units only", async () => {
		const r = (await helper()({
			op: "logs.journal",
			args: { since: 1795650000000 },
		})) as {
			result: string[];
		};
		expect(r.result).toEqual([
			expect.stringMatching(/skyhold-kiosk\.service hello$/),
			expect.stringMatching(/skyhold-system\.service hi$/),
		]);
		const j = calls.find((c) => c[0] === "journalctl")!;
		expect(j).toEqual(
			expect.arrayContaining([
				"-u",
				"skyhold-kiosk.service",
				"--since=@1795650000",
			]),
		);
		expect(
			await helper()({ op: "logs.journal", args: { since: 0, lines: 999999 } }),
		).toMatchObject({ code: "invalid-args" });
	});

	it("reboots through systemctl, and refuses anything else", async () => {
		const h = helper();
		expect(await h({ op: "system.reboot" })).toMatchObject({ ok: true });
		await new Promise((r) => setTimeout(r, 250));
		expect(calls).toContainEqual(["systemctl", "reboot"]);
		expect(await h({ op: "shell", args: { cmd: "id" } })).toMatchObject({
			code: "unknown-operation",
		});
		expect(await h({ op: "__proto__" })).toMatchObject({
			code: "unknown-operation",
		});
		expect(await h(null)).toMatchObject({ code: "bad-request" });
		expect(existsSync(join(root, "store", "state.json"))).toBe(false);
	});
});

describe("socket server", () => {
	it("answers one JSON line per request and refuses oversized ones", async () => {
		const path = join(root, "sock");
		const server = createHelperServer(helper());
		await new Promise<void>((r) => server.listen(path, r));
		const ask = (payload: string) =>
			new Promise<string[]>((resolve) => {
				const out: string[] = [];
				const s = connect(path);
				let buf = "";
				s.on("data", (d) => {
					buf += d.toString();
					const lines = buf.split("\n");
					buf = lines.pop()!;
					out.push(...lines);
					if (
						out.length >= payload.split("\n").filter(Boolean).length ||
						out.some((l) => l.includes("too-large"))
					) {
						s.end();
						resolve(out);
					}
				});
				s.write(payload);
			});
		const [a, b] = await ask('{"op":"update.status"}\nnot json\n');
		expect(JSON.parse(a!)).toMatchObject({ ok: true });
		expect(JSON.parse(b!)).toMatchObject({ code: "bad-request" });
		const [big] = await ask("x".repeat(5000));
		expect(JSON.parse(big!)).toMatchObject({ code: "too-large" });
		server.close();
	});
});
