#!/usr/bin/env node
// Creates the release signing key pair (ADR-026). Writes the public key to
// packaging/release-key.pub (commit it: the package installs it) and prints the private key for
// the RELEASE_SIGNING_KEY secret of the repository's "release" environment. Never commit or log
// the private key; run this once, on a trusted machine.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = join(import.meta.dirname, "..", "packaging", "release-key.pub");
if (existsSync(out) && !process.argv.includes("--force")) {
	console.error(
		`${out} exists; rotating needs a release signed with the old key carrying the new one. Use --force to replace it.`,
	);
	process.exit(1);
}
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
writeFileSync(out, publicKey.export({ type: "spki", format: "pem" }));
console.log(`Public key written to ${out}.`);
console.log(
	"Store this private key as the RELEASE_SIGNING_KEY secret, then clear your terminal:\n",
);
console.log(privateKey.export({ type: "pkcs8", format: "pem" }));
