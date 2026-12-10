import { describe, expect, it } from "vitest";
import { createImmichPlugin } from "../src/plugin";
import { BASE, KEY, fakeImmich } from "./fake-immich";

describe("Test connection (probe, ADR-031)", () => {
	const probe = (
		settings: Record<string, unknown>,
		credentials: Record<string, string>,
	) => {
		const fake = fakeImmich();
		return {
			fake,
			result: createImmichPlugin({ fetch: fake.fetch }).probe!({
				settings,
				credentials,
			}),
		};
	};

	it("succeeds with the right credential, without starting anything", async () => {
		const { fake, result } = probe({ url: BASE }, { apiKey: KEY });
		expect(await result).toEqual({ ok: true });
		expect(fake.requests).toHaveLength(1);
	});

	it("reports a refused credential, missing values and an unreachable service", async () => {
		expect(
			await probe({ url: BASE }, { apiKey: "wrong" }).result,
		).toMatchObject({
			ok: false,
			code: "auth",
		});
		expect(await probe({ url: BASE }, {}).result).toMatchObject({
			code: "invalid",
		});
		expect(
			await probe({ url: "not a url" }, { apiKey: KEY }).result,
		).toMatchObject({
			code: "invalid",
		});
		const { fake, result } = (() => {
			const fake = fakeImmich();
			fake.offline = true;
			return {
				fake,
				result: createImmichPlugin({ fetch: fake.fetch }).probe!({
					settings: { url: BASE },
					credentials: { apiKey: KEY },
				}),
			};
		})();
		expect(await result).toMatchObject({ code: "unreachable" });
		expect(JSON.stringify(fake.requests)).not.toContain(KEY);
	});
});
