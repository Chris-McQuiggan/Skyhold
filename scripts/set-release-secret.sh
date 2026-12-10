#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/.." && pwd)"
cd "$repo_root"

if [[ ! -t 0 ]]; then
	printf 'Run this script in an interactive terminal.\n' >&2
	exit 1
fi
command -v gh >/dev/null || {
	printf 'GitHub CLI (gh) is required.\n' >&2
	exit 1
}
command -v node >/dev/null || {
	printf 'Node.js is required.\n' >&2
	exit 1
}
# The repository this checkout belongs to, or the one given: owner/name.
repository="${1:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
printf 'Setting RELEASE_SIGNING_KEY for %s.\n' "$repository"
if [[ ! -r packaging/release-key.pub ]]; then
	printf 'Missing packaging/release-key.pub.\n' >&2
	exit 1
fi

signing_key=
terminal_state="$(stty -g)"
restore_terminal() {
	stty "$terminal_state" || printf 'Could not restore terminal settings.\n' >&2
	unset signing_key
}
trap restore_terminal EXIT

printf 'Paste the complete PEM, then press Enter on an empty line:\n' >&2
stty -echo
line=
while IFS= read -r line; do
	if [[ -z "$line" ]]; then
		break
	fi
	signing_key+="$line"$'\n'
done
stty "$terminal_state"
printf '\n' >&2
while [[ "$signing_key" == *$'\n' || "$signing_key" == *$'\r' ]]; do
	signing_key=${signing_key%?}
done

if [[ "$signing_key" != '-----BEGIN PRIVATE KEY-----'* ||
	"$signing_key" != *'-----END PRIVATE KEY-----' ]]; then
	printf 'Expected a PKCS#8 private-key PEM; secret was not changed.\n' >&2
	exit 1
fi

if ! printf '%s' "$signing_key" | node --input-type=module -e '
import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";

let pem = "";
for await (const chunk of process.stdin) pem += chunk;

let privateKey;
try {
	privateKey = createPrivateKey(pem);
} catch {
	console.error("The input is not a valid unencrypted PKCS#8 private key.");
	process.exit(1);
}

const publicKey = createPublicKey(readFileSync("packaging/release-key.pub", "utf8"));
const derived = createPublicKey(privateKey).export({ type: "spki", format: "der" });
const expected = publicKey.export({ type: "spki", format: "der" });
if (!derived.equals(expected)) {
	console.error("The private key does not match packaging/release-key.pub.");
	process.exit(1);
}
'; then
	printf 'Secret was not changed.\n' >&2
	exit 1
fi

printf '%s' "$signing_key" |
	gh secret set RELEASE_SIGNING_KEY --env release --repo "$repository"
