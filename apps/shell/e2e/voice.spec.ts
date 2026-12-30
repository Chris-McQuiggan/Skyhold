/**
 * Requests by voice in the real shell: the bundled Seneschal plugin in its own process, against the
 * stand-in for Seneschal from its unit tests. Run `pnpm build` first.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect, test } from "@playwright/test";
import {
	fakeSeneschal,
	TOKEN,
} from "../../../plugins/seneschal/test/fake-seneschal";

const shellDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
	readFileSync(join(shellDir, "../../plugins/seneschal/package.json"), "utf8"),
) as { skyhold: { commandRequests: string[] } };

/**
 * Stands in for YouTube's page of what a search finds. It is empty at first. Then come an advert, a
 * short video, a channel, two videos with their pictures, the second in a row that goes on beyond the
 * side, and one further down.
 */
const RESULTS_PAGE = `<!doctype html><title>Search</title>
<style>body { margin: 0 } .row { display: flex; width: 100%; overflow: hidden } .row > * { flex: none; width: 100% }</style>
<a href="/">Home</a><main></main><script>
	const words = new URLSearchParams(location.search).get("search_query");
	const video = (n, name) =>
		\`<div><a href="/watch?v=\${n}" aria-label="Picture"><img alt=""></a>
		<h3><a href="/watch?v=\${n}&pp=x" aria-label="\${name}, 12 minutes">\${name}</a></h3>
		<a href="/watch?v=\${n}&t=60">At one minute</a></div>\`;
	setTimeout(() => {
		document.querySelector("main").innerHTML =
			'<h3><a href="https://shop.example/watch?v=ad">Buy a bike</a></h3>' +
			'<h3><a href="/shorts/short">Quick tip</a></h3>' +
			'<h3><a href="/@channel">A channel</a></h3>' +
			video("one", "All about " + words) +
			'<div class="row">' + video("two", "Brakes \\u{1F6B2}") + video("side", "At the side") + video("far", "Far off") + "</div>" +
			'<div style="height: 3000px"></div>' + video("low", "Further down");
	}, 700);
</script>`;

/** Its page for one video, which is silent. The player is there only after a while, and waits. */
const VIDEO_PAGE = `<!doctype html><title>An advert</title><script>
	const wav = new Uint8Array(44 + 8000).fill(128);
	const head = new DataView(wav.buffer);
	[..."RIFF"].forEach((c, i) => (wav[i] = c.charCodeAt(0)));
	[..."WAVEfmt "].forEach((c, i) => (wav[8 + i] = c.charCodeAt(0)));
	[..."data"].forEach((c, i) => (wav[36 + i] = c.charCodeAt(0)));
	head.setUint32(4, 36 + 8000, true);
	head.setUint32(16, 16, true);
	head.setUint16(20, 1, true);
	head.setUint16(22, 1, true);
	head.setUint32(24, 8000, true);
	head.setUint32(28, 8000, true);
	head.setUint16(32, 1, true);
	head.setUint16(34, 8, true);
	head.setUint32(40, 8000, true);
	setTimeout(() => {
		const video = document.createElement("audio");
		video.loop = true;
		video.src = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
		document.body.append(video);
	}, 700);
</script><body></body>`;

test("a web app is searched by voice, and plays the video that someone chooses", async () => {
	const seneschal = await fakeSeneschal();
	const dataDir = mkdtempSync(join(tmpdir(), "skyhold-e2e-videos-"));
	writeFileSync(
		join(dataDir, "config.jsonc"),
		JSON.stringify({
			plugins: [
				{ instanceId: "youtube", plugin: "youtube", settings: {} },
				{
					instanceId: "voice",
					plugin: "seneschal",
					settings: seneschal.settings,
					credentialsFromEnv: { token: "SKYHOLD_E2E_SENESCHAL" },
					grants: manifest.skyhold.commandRequests,
				},
			],
		}),
	);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		SKYHOLD_DATA_DIR: dataDir,
		SKYHOLD_E2E_SENESCHAL: TOKEN,
	};
	delete env.ELECTRON_RUN_AS_NODE;
	const app = await electron.launch({ args: [shellDir], env });
	/** Where YouTube's page is, and whether it plays. */
	const page = () =>
		app.evaluate(async ({ webContents }) => {
			const wc = webContents
				.getAllWebContents()
				.find((w) => w.getURL().startsWith("https://www.youtube.com/"));
			if (!wc) return "";
			const { pathname, searchParams } = new URL(wc.getURL());
			const plays = (await wc.executeJavaScript(
				"!(document.querySelector('audio')?.paused ?? true)",
			)) as boolean;
			return `${pathname} ${[...searchParams.values()][0] ?? ""}${plays ? " plays" : ""}`;
		});
	const listed = () => seneschal.lists.item?.values ?? [];
	try {
		await app.firstWindow();
		await app.evaluate(
			({ session }, [results, video]) => {
				session
					.fromPartition("persist:youtube")
					.protocol.handle(
						"https",
						(request) =>
							new Response(
								new URL(request.url).pathname === "/results" ? results : video,
								{ headers: { "Content-Type": "text/html; charset=utf-8" } },
							),
					);
			},
			[RESULTS_PAGE, VIDEO_PAGE] as const,
		);
		await expect
			.poll(() => seneschal.lists.search_app?.values, { timeout: 15_000 })
			.toContainEqual({ value: "web-youtube-youtube", names: ["YouTube"] });

		const query = "bike repairs";
		expect(
			await seneschal.ask("core.search", { query, kind: "video" }),
		).toEqual({
			status: "done",
			outcome: "core.search.shown",
			facts: { app: "YouTube", query },
		});
		await expect.poll(listed).toEqual([
			{ value: "short", names: ["Quick tip"] },
			{ value: "one", names: ["All about bike repairs"] },
			{ value: "two", names: ["Brakes \u{1F6B2}"] },
			{ value: "low", names: ["Further down"] },
		]);
		expect(await page()).toBe("/results bike repairs");

		expect(await seneschal.ask("core.item.open", { item: "two" })).toEqual({
			status: "done",
			outcome: "core.video.playing",
			facts: { title: "Brakes \u{1F6B2}" },
		});
		await expect.poll(page, { timeout: 10_000 }).toBe("/watch two plays");
		await expect.poll(listed).toEqual([]);

		// The first that is found, without anyone choosing it.
		expect(
			await seneschal.ask("core.search.play", {
				query: "punctures",
				app: "web-youtube-youtube",
			}),
		).toEqual({
			status: "done",
			outcome: "core.video.playing",
			facts: { title: "All about punctures" },
		});
		await expect.poll(page, { timeout: 10_000 }).toBe("/watch one plays");
		expect(await seneschal.ask("core.media.stop")).toEqual({
			status: "done",
			outcome: "core.media.stopped",
		});
		await expect.poll(page).toBe("/watch one");
		expect(seneschal.problems).toEqual([]);
	} finally {
		await app.close();
		await seneschal.close();
	}
});
