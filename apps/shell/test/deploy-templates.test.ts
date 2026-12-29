import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadHostConfig, parseJsonc, type HostConfig } from "../src/config";

// The settings templates that skyhold-setup installs (deploy README, "Production
// configuration"). These tests keep them valid and in step with the code that reads them.
const deploy = (name: string) =>
	fileURLToPath(new URL(`../deploy/${name}`, import.meta.url));
const read = (name: string) => readFileSync(deploy(name), "utf8");

describe("deployment settings templates", () => {
	it("config.example.jsonc loads cleanly, with every plugin instance disabled", () => {
		const { config, problem } = loadHostConfig(
			deploy("config.example.jsonc"),
			{},
		);
		expect(problem).toBeUndefined();
		expect(config.plugins?.map((p) => [p.plugin, p.enabled])).toEqual([
			["home-assistant", false],
			["mealie", false],
			["immich", false],
			["music-assistant", false],
			["jellyfin", false],
			["jellyfin", false],
			["audiobookshelf", false],
			["audiobookshelf", false],
			["youtube", false],
			["youtube", false],
			["dlna", false],
			["uk-transit", false],
			["seneschal", false],
		]);
	});

	it("config.example.jsonc grants each plugin only what it asks for", () => {
		const config = parseJsonc(read("config.example.jsonc")) as HostConfig;
		for (const p of config.plugins ?? []) {
			const { skyhold } = JSON.parse(
				readFileSync(
					new URL(`../../../plugins/${p.plugin}/package.json`, import.meta.url),
					"utf8",
				),
			) as { skyhold: { commandRequests?: string[] } };
			const asked = skyhold.commandRequests ?? [];
			for (const grant of p.grants ?? [])
				expect(asked, p.instanceId).toContain(grant);
			// A voice assistant is of no use without any.
			if (p.plugin === "seneschal")
				expect([...p.grants!].sort()).toEqual([...asked].sort());
		}
	});

	it("secrets.example.env lists every variable config.example.jsonc names", () => {
		const config = parseJsonc(read("config.example.jsonc")) as HostConfig;
		const named = (config.plugins ?? []).flatMap((p) => [
			...Object.values(p.settingsFromEnv ?? {}),
			...Object.values(p.credentialsFromEnv ?? {}),
		]);
		const secrets = read("secrets.example.env");
		for (const v of [...named, "SKYHOLD_MQTT_PASSWORD"])
			expect(secrets).toMatch(new RegExp(`^# ${v}=`, "m"));
		// Every key is commented out: the template sets nothing.
		expect(secrets).not.toMatch(/^[A-Z_]+=/m);
	});

	it("kiosk.example.env documents every setting kiosk-session reads", () => {
		const used = new Set(
			read("kiosk-session").match(/\bSKYHOLD_[A-Z_]+\b/g) ?? [],
		);
		const example = read("kiosk.example.env");
		for (const v of used) expect(example).toMatch(new RegExp(`^# ${v}=`, "m"));
		expect(example).toMatch(/^# WLR_DRM_DEVICES=/m);
		expect(example).not.toMatch(/^[A-Z_]+=/m);
	});
});
