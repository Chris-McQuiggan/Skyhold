#!/usr/bin/env node
// Draft releases on GitHub or Forgejo, so the release workflow needs no forge-specific action
// (ADR-013, ADR-026). Hubs never see a draft: the updater reads only the latest published release.
//
//   node scripts/forge-release.mjs draft    <tag>            create the draft (or reuse one)
//   node scripts/forge-release.mjs upload   <tag> <file>...  add assets, replacing same names
//   node scripts/forge-release.mjs download <tag> <dir>      fetch its .deb assets
//   node scripts/forge-release.mjs publish  <tag>            make it a normal release
//
// Environment: FORGE_TOKEN (a token that may write releases), and GITHUB_API_URL and
// GITHUB_REPOSITORY as both GitHub Actions and Forgejo Actions set them. The API is Forgejo's
// unless GITHUB_API_URL is GitHub's own.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** @typedef {{ api: string, repository: string, token: string, fetch?: typeof fetch }} Forge */

export const isGitHub = (api) => /^https:\/\/api\.github\.com\/?$/.test(api);

function client(/** @type {Forge} */ f) {
	const github = isGitHub(f.api);
	const base = f.api.replace(/\/$/, "");
	const doFetch = f.fetch ?? fetch;
	const auth = github ? `Bearer ${f.token}` : `token ${f.token}`;
	async function call(method, url, body, headers = {}) {
		const r = await doFetch(url, {
			method,
			headers: {
				Authorization: auth,
				Accept: github ? "application/vnd.github+json" : "application/json",
				...(body && !(body instanceof FormData) && !(body instanceof Uint8Array)
					? { "Content-Type": "application/json" }
					: {}),
				...headers,
			},
			...(body === undefined
				? {}
				: {
						body:
							body instanceof FormData || body instanceof Uint8Array
								? body
								: JSON.stringify(body),
					}),
		});
		if (!r.ok)
			throw new Error(`${method} ${url}: HTTP ${r.status} ${await r.text()}`);
		return r.status === 204 ? null : r;
	}
	const repo = `${base}/repos/${f.repository}`;
	return { github, call, repo };
}

/** The release for a tag, drafts included, or null. */
export async function findRelease(/** @type {Forge} */ f, tag) {
	const { call, repo } = client(f);
	for (let page = 1; page <= 10; page++) {
		const list = await (
			await call("GET", `${repo}/releases?per_page=50&limit=50&page=${page}`)
		).json();
		const found = list.find((r) => r.tag_name === tag);
		if (found) return found;
		if (list.length < 50) return null;
	}
	return null;
}

export async function draft(/** @type {Forge} */ f, tag) {
	const existing = await findRelease(f, tag);
	if (existing) {
		if (!existing.draft) throw new Error(`${tag} is already published`);
		return existing;
	}
	const { github, call, repo } = client(f);
	return (
		await call("POST", `${repo}/releases`, {
			tag_name: tag,
			name: `Skyhold ${tag.replace(/^v/, "")}`,
			draft: true,
			// Git tags cannot hold "~": a release candidate is tagged v1.2.0-rc1.
			prerelease: tag.includes("-"),
			...(github ? { generate_release_notes: true } : {}),
		})
	).json();
}

async function requireDraft(f, tag) {
	const release = await findRelease(f, tag);
	if (!release) throw new Error(`No draft release for ${tag}`);
	if (!release.draft) throw new Error(`${tag} is already published`);
	return release;
}

export async function upload(/** @type {Forge} */ f, tag, files) {
	const { github, call, repo } = client(f);
	const release = await requireDraft(f, tag);
	for (const file of files) {
		const name = basename(file);
		const old = (release.assets ?? []).find((a) => a.name === name);
		if (old)
			await call(
				"DELETE",
				github
					? `${repo}/releases/assets/${old.id}`
					: `${repo}/releases/${release.id}/assets/${old.id}`,
			);
		const bytes = new Uint8Array(readFileSync(file));
		if (github) {
			const url = release.upload_url.replace(/\{.*\}$/, "");
			await call("POST", `${url}?name=${encodeURIComponent(name)}`, bytes, {
				"Content-Type": "application/octet-stream",
			});
		} else {
			const form = new FormData();
			form.append("attachment", new Blob([bytes]), name);
			await call(
				"POST",
				`${repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
				form,
			);
		}
		console.log(`Uploaded ${name} to ${tag}`);
	}
}

export async function download(/** @type {Forge} */ f, tag, dir) {
	const { github, call } = client(f);
	const release = await requireDraft(f, tag);
	mkdirSync(dir, { recursive: true });
	const debs = (release.assets ?? []).filter((a) => a.name.endsWith(".deb"));
	if (!debs.length) throw new Error(`No packages on the draft ${tag}`);
	for (const a of debs) {
		const r = github
			? await call("GET", a.url, undefined, {
					Accept: "application/octet-stream",
				})
			: await call("GET", a.browser_download_url, undefined, {
					Accept: "application/octet-stream",
				});
		writeFileSync(join(dir, a.name), new Uint8Array(await r.arrayBuffer()));
		console.log(`Downloaded ${a.name}`);
	}
	return debs.map((a) => a.name);
}

export async function publish(/** @type {Forge} */ f, tag) {
	const { call, repo } = client(f);
	const release = await requireDraft(f, tag);
	await call("PATCH", `${repo}/releases/${release.id}`, { draft: false });
	console.log(`Published ${tag}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const [command, tag, ...rest] = process.argv.slice(2);
	const forge = {
		api: process.env.GITHUB_API_URL ?? "",
		repository: process.env.GITHUB_REPOSITORY ?? "",
		token: process.env.FORGE_TOKEN ?? "",
	};
	if (!forge.api || !forge.repository || !forge.token || !tag) {
		console.error(
			"usage: FORGE_TOKEN=… GITHUB_API_URL=… GITHUB_REPOSITORY=owner/name node scripts/forge-release.mjs draft|upload|download|publish <tag> [files|dir]",
		);
		process.exit(2);
	}
	const run = { draft, upload, download, publish }[command];
	if (!run) {
		console.error(`Unknown command ${command}`);
		process.exit(2);
	}
	await run(forge, tag, command === "download" ? rest[0] : rest);
}
