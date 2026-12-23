import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCore } from "@skyhold/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	openCredentials,
	sealCredentials,
	WrongPassphraseError,
} from "../src/credentials/backup";
import { reportCredentialStatus } from "../src/credentials/host";
import {
	CREDKEY_NAME,
	keyringProvider,
	selectProvider,
	systemdProvider,
	type KeyProvider,
	type SafeStorageLike,
} from "../src/credentials/providers";
import {
	CredentialError,
	CredentialStore,
	ENCRYPTED_FILE,
	PLAINTEXT_FILE,
} from "../src/credentials/store";

let dir: string;
let credDir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "sky-cred-"));
	credDir = mkdtempSync(join(tmpdir(), "sky-credkey-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
	rmSync(credDir, { recursive: true, force: true });
});

function systemd(seed = "a"): KeyProvider {
	writeFileSync(join(credDir, CREDKEY_NAME), Buffer.alloc(32, seed));
	return systemdProvider({ CREDENTIALS_DIRECTORY: credDir })!;
}

const SECRET = "eyJhbGciOiJIUzI1NiJ9.super-secret-token";

describe("key providers", () => {
	it("systemd needs the credential file with at least 32 bytes", () => {
		expect(systemdProvider({})).toBeNull();
		expect(systemdProvider({ CREDENTIALS_DIRECTORY: credDir })).toBeNull();
		writeFileSync(join(credDir, CREDKEY_NAME), "short");
		expect(systemdProvider({ CREDENTIALS_DIRECTORY: credDir })).toBeNull();
		expect(systemd().id).toBe("systemd");
	});

	it("systemd wraps and unwraps, and another key cannot unwrap", async () => {
		const a = systemd("a");
		const key = Buffer.alloc(32, 7);
		const wrapped = await a.wrap(key);
		expect(await a.unwrap(wrapped)).toEqual(key);
		const b = systemd("b");
		await expect(b.unwrap(wrapped)).rejects.toThrow();
	});

	function fakeSafeStorage(backend: string): SafeStorageLike {
		return {
			getSelectedStorageBackend: () => backend,
			isAsyncEncryptionAvailable: async () => true,
			encryptStringAsync: async (s) => Buffer.from(`enc:${s}`),
			decryptStringAsync: async (b) => ({
				result: b.toString().replace(/^enc:/, ""),
			}),
		};
	}

	it("keyring is used only with a real keyring backend", async () => {
		expect(await keyringProvider(fakeSafeStorage("basic_text"))).toBeNull();
		expect(await keyringProvider(fakeSafeStorage("unknown"))).toBeNull();
		const p = await keyringProvider(fakeSafeStorage("gnome_libsecret"));
		expect(p?.id).toBe("keyring");
		const key = Buffer.alloc(32, 3);
		expect(await p!.unwrap(await p!.wrap(key))).toEqual(key);
	});

	it("prefers systemd over the keyring", async () => {
		systemd();
		const p = await selectProvider(fakeSafeStorage("kwallet5"), {
			CREDENTIALS_DIRECTORY: credDir,
		});
		expect(p?.id).toBe("systemd");
		expect((await selectProvider(fakeSafeStorage("kwallet5"), {}))?.id).toBe(
			"keyring",
		);
		expect(await selectProvider(null, {})).toBeNull();
	});
});

describe("encrypted store", () => {
	it("stores values encrypted, with mode 0600, and reads them back", async () => {
		const provider = systemd();
		const store = await CredentialStore.open({ dir, provider });
		expect(store.status()).toMatchObject({ mode: "encrypted", count: 0 });
		await store.set("plugin:ha", "token", SECRET);
		const raw = readFileSync(join(dir, ENCRYPTED_FILE), "utf8");
		expect(raw).not.toContain(SECRET);
		expect(raw).not.toContain("super-secret");
		expect(statSync(join(dir, ENCRYPTED_FILE)).mode & 0o777).toBe(0o600);
		const again = await CredentialStore.open({ dir, provider });
		expect(again.get("plugin:ha", "token")).toBe(SECRET);
		expect(again.scope("plugin:ha")).toEqual({ token: SECRET });
		expect(again.list()).toEqual([
			{ scope: "plugin:ha", name: "token", updatedAt: expect.any(Number) },
		]);
	});

	it("binds each entry to its key, so a moved value does not decrypt", async () => {
		const provider = systemd();
		const store = await CredentialStore.open({ dir, provider });
		await store.set("plugin:ha", "token", SECRET);
		await store.set("plugin:mealie", "token", "other");
		const path = join(dir, ENCRYPTED_FILE);
		const file = JSON.parse(readFileSync(path, "utf8"));
		file.entries["plugin:mealie/token"] = file.entries["plugin:ha/token"];
		writeFileSync(path, JSON.stringify(file));
		const warnings: string[] = [];
		const again = await CredentialStore.open({
			dir,
			provider,
			warn: (m) => warnings.push(m),
		});
		expect(again.get("plugin:ha", "token")).toBe(SECRET);
		expect(again.get("plugin:mealie", "token")).toBeUndefined();
		expect(again.status().problem).toMatch(/could not be read/);
	});

	it("keeps the file aside when the provider changes, never deleting it", async () => {
		const store = await CredentialStore.open({ dir, provider: systemd("a") });
		await store.set("plugin:ha", "token", SECRET);
		const changed = await CredentialStore.open({
			dir,
			provider: systemd("b"),
			now: () => 42,
		});
		expect(changed.status()).toMatchObject({ mode: "encrypted", count: 0 });
		expect(changed.status().problem).toMatch(/kept aside/);
		expect(existsSync(join(dir, `${ENCRYPTED_FILE}.42.unreadable`))).toBe(true);
		await changed.set("plugin:ha", "token", "new");
		expect(changed.status().problem).toBeUndefined();
	});

	it("keeps a damaged file aside instead of failing to start", async () => {
		const store = await CredentialStore.open({ dir, provider: systemd("a") });
		await store.set("plugin:ha", "token", SECRET);
		const path = join(dir, ENCRYPTED_FILE);
		const file = JSON.parse(readFileSync(path, "utf8"));
		writeFileSync(path, JSON.stringify({ ...file, entries: null }));
		const damaged = await CredentialStore.open({
			dir,
			provider: systemd("a"),
			now: () => 43,
		});
		expect(damaged.status()).toMatchObject({ mode: "encrypted", count: 0 });
		expect(damaged.status().problem).toMatch(/could not be read/);
		expect(damaged.status().problemSays).toEqual({
			key: "api.credentials.unreadable",
		});
		expect(existsSync(join(dir, `${ENCRYPTED_FILE}.43.unreadable`))).toBe(true);
	});

	it("refuses to read or write when the provider is missing", async () => {
		const store = await CredentialStore.open({ dir, provider: systemd() });
		await store.set("plugin:ha", "token", SECRET);
		const missing = await CredentialStore.open({
			dir,
			provider: null,
			allowPlaintext: true,
		});
		expect(missing.status().mode).toBe("unavailable");
		await expect(missing.set("plugin:ha", "token", "x")).rejects.toMatchObject({
			code: "unavailable",
		});
		expect(existsSync(join(dir, PLAINTEXT_FILE))).toBe(false);
	});

	it("clears entries and scopes", async () => {
		const store = await CredentialStore.open({ dir, provider: systemd() });
		await store.set("plugin:ha", "token", SECRET);
		await store.set("plugin:ha", "other", "x");
		await store.set("hub:mqtt", "password", "p");
		expect(await store.clear("plugin:ha", "token")).toBe(true);
		expect(await store.clear("plugin:ha", "token")).toBe(false);
		expect(await store.clearScope("plugin:ha")).toBe(1);
		expect(store.list().map((e) => `${e.scope}/${e.name}`)).toEqual([
			"hub:mqtt/password",
		]);
	});

	it("validates keys and values without echoing them", async () => {
		const store = await CredentialStore.open({ dir, provider: systemd() });
		await expect(store.set("ha", "token", "x")).rejects.toBeInstanceOf(
			CredentialError,
		);
		await expect(store.set("plugin:ha", "bad name", "x")).rejects.toMatchObject(
			{ code: "invalid-key" },
		);
		await expect(store.set("plugin:ha", "token", "")).rejects.toMatchObject({
			code: "invalid-value",
		});
		const error = await store
			.set("plugin:ha", "token", "x".repeat(17_000))
			.catch((e: Error) => e);
		expect(String((error as Error).message)).not.toContain("xxxx");
	});
});

describe("plaintext store (ADR-014)", () => {
	it("refuses to save until acknowledged", async () => {
		let given = false;
		const store = await CredentialStore.open({
			dir,
			provider: null,
			acknowledgement: { given: () => given, record: () => (given = true) },
		});
		expect(store.status().mode).toBe("unacknowledged");
		await expect(store.set("plugin:ha", "token", SECRET)).rejects.toMatchObject(
			{ code: "plaintext-not-acknowledged" },
		);
		store.acknowledgePlaintext();
		expect(given).toBe(true);
		await store.set("plugin:ha", "token", SECRET);
		expect(store.status()).toMatchObject({ mode: "plaintext", count: 1 });
		expect(statSync(join(dir, PLAINTEXT_FILE)).mode & 0o777).toBe(0o600);
		const again = await CredentialStore.open({ dir, provider: null });
		expect(again.get("plugin:ha", "token")).toBe(SECRET);
	});

	it("treats allowPlaintext in the configuration as the acknowledgement", async () => {
		const store = await CredentialStore.open({
			dir,
			provider: null,
			allowPlaintext: true,
		});
		expect(store.status().mode).toBe("plaintext");
		const warnings: string[] = [];
		await CredentialStore.open({
			dir,
			provider: null,
			allowPlaintext: true,
			warn: (m) => warnings.push(m),
		});
		expect(warnings.join()).toMatch(/unencrypted/);
		expect(warnings.join()).not.toContain(SECRET);
	});

	it("upgrades to encrypted when a provider appears, then deletes the plaintext", async () => {
		const plain = await CredentialStore.open({
			dir,
			provider: null,
			allowPlaintext: true,
		});
		await plain.set("plugin:ha", "token", SECRET);
		const upgraded = await CredentialStore.open({ dir, provider: systemd() });
		expect(upgraded.status().mode).toBe("encrypted");
		expect(upgraded.status().notice).toMatch(/replacing those tokens/);
		expect(upgraded.get("plugin:ha", "token")).toBe(SECRET);
		expect(existsSync(join(dir, PLAINTEXT_FILE))).toBe(false);
		expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
		expect(readFileSync(join(dir, ENCRYPTED_FILE), "utf8")).not.toContain(
			SECRET,
		);
	});
});

describe("backup sealing", () => {
	it("round-trips with the passphrase and refuses a wrong one", async () => {
		const sealed = await sealCredentials(
			{ "plugin:ha/token": { value: SECRET, at: 1 } },
			"correct horse",
		);
		expect(JSON.stringify(sealed)).not.toContain(SECRET);
		expect(await openCredentials(sealed, "correct horse")).toEqual({
			"plugin:ha/token": { value: SECRET, at: 1 },
		});
		await expect(openCredentials(sealed, "wrong horse")).rejects.toBeInstanceOf(
			WrongPassphraseError,
		);
	});

	it("refuses short passphrases and hostile parameters", async () => {
		await expect(sealCredentials({}, "short")).rejects.toThrow(/8 characters/);
		const sealed = await sealCredentials({}, "long enough");
		await expect(
			openCredentials({ ...sealed, N: 2 ** 30 }, "long enough"),
		).rejects.toThrow(/not valid/);
	});
});

describe("storage state on the panel (ADR-014)", () => {
	it("shows unencrypted storage under Settings › System, not in the health checklist", async () => {
		const core = createCore();
		const store = await CredentialStore.open({
			dir,
			provider: null,
			allowPlaintext: true,
		});
		await store.set("plugin:ha", "token", SECRET);
		reportCredentialStatus(core, store);
		expect(core.state.get("settings.credentials")).toEqual({
			mode: "plaintext",
			provider: null,
		});
		expect(core.state.get("health.items.credentials")).toBeUndefined();
		core.stop();
	});
});
