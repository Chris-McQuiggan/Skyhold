import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// A release script without types.
const script = pathToFileURL(
	resolve(import.meta.dirname, "../../../scripts/forge-release.mjs"),
).href;
interface Forge {
	api: string;
	repository: string;
	token: string;
	fetch: typeof fetch;
}
const { draft, upload, download, publish } = (await import(script)) as {
	draft(f: Forge, tag: string): Promise<unknown>;
	upload(f: Forge, tag: string, files: string[]): Promise<void>;
	download(f: Forge, tag: string, dir: string): Promise<string[]>;
	publish(f: Forge, tag: string): Promise<void>;
};

interface Asset {
	id: number;
	name: string;
	bytes: Uint8Array;
}
interface Release {
	id: number;
	tag_name: string;
	draft: boolean;
	prerelease: boolean;
	assets: Asset[];
}

/** An in-memory forge answering the GitHub or the Forgejo releases API. */
function fakeForge(flavour: "github" | "forgejo") {
	const api =
		flavour === "github"
			? "https://api.github.com"
			: "https://forge.example/api/v1";
	const repo = `${api}/repos/me/hub`;
	const releases: Release[] = [];
	const auths = new Set<string>();
	let next = 1;
	const view = (r: Release) => ({
		...r,
		upload_url: `https://uploads.github.com/repos/me/hub/releases/${r.id}/assets{?name,label}`,
		assets: r.assets.map((a) => ({
			id: a.id,
			name: a.name,
			url: `${repo}/releases/assets/${a.id}`,
			browser_download_url: `https://forge.example/attachments/${a.id}`,
		})),
	});
	const json = (v: unknown, status = 200) =>
		new Response(JSON.stringify(v), { status });
	const fetch = (async (input: string | URL, init: RequestInit = {}) => {
		const url = String(input);
		const method = init.method ?? "GET";
		auths.add(String((init.headers as Record<string, string>).Authorization));
		const assetId = (s: string) => Number(s.split("/").pop());
		const all = releases.flatMap((r) => r.assets.map((a) => ({ r, a })));
		if (method === "GET" && url.startsWith(`${repo}/releases?`))
			return json(releases.map(view));
		if (method === "POST" && url === `${repo}/releases`) {
			const body = JSON.parse(String(init.body)) as Release;
			const r = {
				id: next++,
				tag_name: body.tag_name,
				draft: body.draft,
				prerelease: body.prerelease,
				assets: [],
			};
			releases.push(r);
			return json(view(r), 201);
		}
		const upload = url.match(/\/releases\/(\d+)\/assets\?name=([^&]+)$/);
		if (method === "POST" && upload) {
			const r = releases.find((x) => x.id === Number(upload[1]))!;
			const bytes =
				init.body instanceof FormData
					? new Uint8Array(
							await (init.body.get("attachment") as Blob).arrayBuffer(),
						)
					: (init.body as Uint8Array);
			r.assets.push({
				id: next++,
				name: decodeURIComponent(upload[2]!),
				bytes,
			});
			return json({}, 201);
		}
		if (method === "DELETE") {
			for (const r of releases)
				r.assets = r.assets.filter((a) => a.id !== assetId(url));
			return new Response(null, { status: 204 });
		}
		if (method === "GET") {
			const hit = all.find(({ a }) => a.id === assetId(url));
			if (hit) return new Response(Buffer.from(hit.a.bytes));
		}
		if (method === "PATCH") {
			const r = releases.find((x) => x.id === assetId(url))!;
			Object.assign(r, JSON.parse(String(init.body)));
			return json(view(r));
		}
		return json({ message: "not found" }, 404);
	}) as typeof globalThis.fetch;
	return {
		forge: { api, repository: "me/hub", token: "t0ken", fetch },
		releases,
		auths,
	};
}

describe("draft releases on either forge (ADR-013, ADR-026)", () => {
	for (const flavour of ["github", "forgejo"] as const)
		it(`drafts, uploads, downloads and publishes on ${flavour}`, async () => {
			const { forge, releases, auths } = fakeForge(flavour);
			const dir = mkdtempSync(join(tmpdir(), "sky-forge-"));
			const deb = join(dir, "skyhold_1.2.0_amd64.deb");
			writeFileSync(deb, "first");
			await draft(forge, "v1.2.0-rc1");
			// A second job reuses the same draft.
			await draft(forge, "v1.2.0-rc1");
			expect(releases).toHaveLength(1);
			expect(releases[0]).toMatchObject({ draft: true, prerelease: true });
			await upload(forge, "v1.2.0-rc1", [deb]);
			// A rerun replaces an asset of the same name.
			writeFileSync(deb, "second");
			await upload(forge, "v1.2.0-rc1", [deb]);
			expect(releases[0]!.assets.map((a) => a.name)).toEqual([
				"skyhold_1.2.0_amd64.deb",
			]);
			const out = mkdtempSync(join(tmpdir(), "sky-forge-out-"));
			expect(await download(forge, "v1.2.0-rc1", out)).toEqual([
				"skyhold_1.2.0_amd64.deb",
			]);
			expect(readFileSync(join(out, "skyhold_1.2.0_amd64.deb"), "utf8")).toBe(
				"second",
			);
			await publish(forge, "v1.2.0-rc1");
			expect(releases[0]!.draft).toBe(false);
			await expect(upload(forge, "v1.2.0-rc1", [deb])).rejects.toThrow(
				/already published/,
			);
			expect([...auths]).toEqual([
				flavour === "github" ? "Bearer t0ken" : "token t0ken",
			]);
		});
});
