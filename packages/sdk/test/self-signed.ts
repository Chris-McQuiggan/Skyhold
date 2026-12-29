/**
 * A certificate that nobody has signed, made when a test needs one, so that no key is kept in the
 * repository: P-256, as a service on the home network makes for itself.
 */
import {
	createSign,
	generateKeyPairSync,
	randomBytes,
	X509Certificate,
} from "node:crypto";

/** One DER value: its tag, its length and what it holds. */
function der(tag: number, ...parts: Uint8Array[]): Buffer {
	const body = Buffer.concat(parts);
	const size = body.length;
	const length =
		size < 0x80
			? [size]
			: size <= 0xff
				? [0x81, size]
				: [0x82, size >> 8, size & 0xff];
	return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const SEQUENCE = 0x30;
const hex = (text: string) => Buffer.from(text, "hex");
/** ecdsa-with-SHA256. */
const ALGORITHM = der(SEQUENCE, hex("06082a8648ce3d040302"));

const utcTime = (at: Date) =>
	der(
		0x17,
		Buffer.from(`${at.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`),
	);

export interface SelfSigned {
	cert: string;
	key: string;
	/** SHA-256 in hex with colons, as Node gives it. */
	fingerprint: string;
}

export function selfSigned(name = "localhost"): SelfSigned {
	const { privateKey, publicKey } = generateKeyPairSync("ec", {
		namedCurve: "P-256",
	});
	// Its common name, for both the subject and the issuer.
	const who = der(
		SEQUENCE,
		der(0x31, der(SEQUENCE, hex("0603550403"), der(0x0c, Buffer.from(name)))),
	);
	const day = 86_400_000;
	const body = der(
		SEQUENCE,
		der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
		ALGORITHM,
		who,
		der(
			SEQUENCE,
			utcTime(new Date(Date.now() - day)),
			utcTime(new Date(Date.now() + day)),
		),
		who,
		publicKey.export({ type: "spki", format: "der" }),
	);
	const signature = createSign("sha256").update(body).sign(privateKey);
	const cert = der(
		SEQUENCE,
		body,
		ALGORITHM,
		der(0x03, Buffer.from([0]), signature),
	);
	return {
		cert: `-----BEGIN CERTIFICATE-----\n${cert.toString("base64")}\n-----END CERTIFICATE-----\n`,
		key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
		fingerprint: new X509Certificate(cert).fingerprint256,
	};
}
