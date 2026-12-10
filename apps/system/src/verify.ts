/**
 * Release verification (ADR-026): `SHA256SUMS` lists each package's SHA-256, and
 * `SHA256SUMS.sig` is an Ed25519 signature over that file, checked with the release public key
 * that ships in the package. Node.js built-ins only. The hub checks after downloading; the
 * helper checks again before installing, because it does not trust the hub.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";

/** Debian architecture names for this machine. */
export function debianArch(
	arch: string = process.arch,
): "amd64" | "arm64" | null {
	return arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
}

export const packageName = (version: string, arch: string) =>
	`skyhold_${version}_${arch}.deb`;

/** Parse `sha256sum` output: `<hex>  <name>` (or `<hex> *<name>`) per line. */
export function parseSums(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of text.split("\n")) {
		const m = /^([0-9a-f]{64}) [ *]([A-Za-z0-9._~+-]+)$/.exec(line.trim());
		if (m) out.set(m[2]!, m[1]!);
	}
	return out;
}

/** True when `signature` is a valid Ed25519 signature of `sums` by the PEM public key. */
export function signatureValid(
	sums: Buffer,
	signature: Buffer,
	publicKeyPem: string,
): boolean {
	try {
		const key = createPublicKey(publicKeyPem);
		if (key.asymmetricKeyType !== "ed25519") return false;
		return verify(null, sums, key, signature);
	} catch {
		return false;
	}
}

export function sha256File(path: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = createHash("sha256");
		createReadStream(path)
			.on("data", (chunk) => hash.update(chunk))
			.on("error", reject)
			.on("end", () => resolve(hash.digest("hex")));
	});
}

export class VerifyError extends Error {
	constructor(
		readonly code: "signature" | "hash" | "missing",
		message: string,
	) {
		super(message);
		this.name = "VerifyError";
	}
}

/** Check one package against signed sums. Throws `VerifyError`. */
export async function verifyPackage(options: {
	sums: Buffer;
	signature: Buffer;
	publicKeyPem: string;
	packagePath: string;
	packageFile: string;
}): Promise<void> {
	if (!signatureValid(options.sums, options.signature, options.publicKeyPem))
		throw new VerifyError("signature", "The release signature is not valid");
	const expected = parseSums(options.sums.toString("utf8")).get(
		options.packageFile,
	);
	if (!expected)
		throw new VerifyError(
			"missing",
			"The signed checksums do not list this package",
		);
	if ((await sha256File(options.packagePath)) !== expected)
		throw new VerifyError(
			"hash",
			"The package does not match its signed checksum",
		);
}
