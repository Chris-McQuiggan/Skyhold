#!/usr/bin/env node
// Writes SHA256SUMS for the packages in a directory and signs it with Ed25519 (ADR-026):
//
//   RELEASE_SIGNING_KEY="<PEM>" node scripts/sign-release.mjs dist-deb
//
// Verifies the signature with packaging/release-key.pub before finishing, so a release never
// ships a signature the hubs would refuse.
import {
	createHash,
	createPrivateKey,
	createPublicKey,
	sign,
	verify,
} from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const pem = process.env.RELEASE_SIGNING_KEY;
if (!dir || !pem) {
	console.error(
		"usage: RELEASE_SIGNING_KEY=<PEM> node scripts/sign-release.mjs <dir>",
	);
	process.exit(2);
}
const debs = readdirSync(dir)
	.filter((f) => /^skyhold_[^_]+_(amd64|arm64)\.deb$/.test(f))
	.sort();
if (!debs.length) throw new Error(`No packages in ${dir}`);
const sums =
	debs
		.map(
			(f) =>
				`${createHash("sha256")
					.update(readFileSync(join(dir, f)))
					.digest("hex")}  ${f}`,
		)
		.join("\n") + "\n";
const signature = sign(null, Buffer.from(sums), createPrivateKey(pem));
const pub = createPublicKey(
	readFileSync(
		join(import.meta.dirname, "..", "packaging", "release-key.pub"),
		"utf8",
	),
);
if (!verify(null, Buffer.from(sums), pub, signature))
	throw new Error("The signing key does not match packaging/release-key.pub");
writeFileSync(join(dir, "SHA256SUMS"), sums);
writeFileSync(join(dir, "SHA256SUMS.sig"), signature);
console.log(`Signed ${debs.length} package(s):\n${sums}`);
