import { describe, expect, it } from "vitest";
import { createMealiePlugin } from "../src/plugin";
import { BASE, TOKEN, fakeMealie } from "./fake-mealie";

describe("Test connection (probe, ADR-031)", () => {
	const probe = (
		settings: Record<string, unknown>,
		credentials: Record<string, string>,
	) => {
		const fake = fakeMealie();
		return {
			fake,
			result: createMealiePlugin({ fetch: fake.fetch }).probe!({
				settings,
				credentials,
			}),
		};
	};

	it("succeeds with the right credential, without starting anything", async () => {
		const { fake, result } = probe({ url: BASE }, { token: TOKEN });
		expect(await result).toEqual({ ok: true });
		expect(fake.requests).toHaveLength(1);
	});

	it("reports a refused credential, missing values and an unreachable service", async () => {
		expect(await probe({ url: BASE }, { token: "wrong" }).result).toMatchObject(
			{
				ok: false,
				code: "auth",
			},
		);
		expect(await probe({ url: BASE }, {}).result).toMatchObject({
			code: "invalid",
		});
		expect(
			await probe({ url: "not a url" }, { token: TOKEN }).result,
		).toMatchObject({
			code: "invalid",
		});
		const { fake, result } = (() => {
			const fake = fakeMealie();
			fake.offline = true;
			return {
				fake,
				result: createMealiePlugin({ fetch: fake.fetch }).probe!({
					settings: { url: BASE },
					credentials: { token: TOKEN },
				}),
			};
		})();
		expect(await result).toMatchObject({ code: "unreachable" });
		expect(JSON.stringify(fake.requests)).not.toContain(TOKEN);
	});
});
