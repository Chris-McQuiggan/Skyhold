import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";

const calls: Array<{ name: string; args: unknown }> = [];
let answers: Record<string, (args?: unknown) => unknown> = {};
vi.mock("../src/api", () => ({
	op: vi.fn(async (name: string, args?: unknown) => {
		calls.push({ name, args });
		return answers[name]?.(args) ?? {};
	}),
	session: vi.fn(async () => answers.session?.()),
	ApiError: class ApiError extends Error {
		constructor(
			readonly status: number,
			readonly code: string,
			message: string,
		) {
			super(message);
		}
	},
}));
const { ApiError } = await import("../src/api");
const { default: UpdatesPage } = await import("../src/pages/UpdatesPage.vue");
const { useRestart } = await import("../src/restart");

const MB = 1024 * 1024;
const offer = {
	installed: "1.0.0",
	repository: "o/r",
	defaultRepository: "o/r",
	available: true,
	version: "1.1.0",
	notes: "What is new",
	sizeBytes: 100 * MB,
	checkedAt: 1,
	downloaded: false,
	canInstall: true,
	canRollback: false,
	busy: false,
};
const reload = vi.fn();
const lost = () => {
	throw new TypeError("Failed to fetch");
};
let page: ReturnType<typeof mount> | undefined;
async function open(status: object = offer) {
	answers["updates.status"] = () => status;
	page = mount(UpdatesPage, {
		global: {
			plugins: [i18n],
			stubs: { OsUpdates: true, UpdateSource: true },
		},
	});
	await flushPromises();
	return page;
}
const tick = async () => {
	await vi.advanceTimersByTimeAsync(1_000);
	await flushPromises();
};

beforeEach(() => {
	vi.useFakeTimers();
	calls.length = 0;
	answers = {};
	reload.mockClear();
	vi.stubGlobal("location", { ...window.location, reload });
});
afterEach(() => {
	page?.unmount();
	page = undefined;
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("Updates page (ADR-045)", () => {
	it("says how large the download is and shows the release notes", async () => {
		const w = await open();
		expect(w.get("[data-update-size]").text()).toContain("100 MB");
		expect(w.text()).toContain("What is new");
		expect(w.get("[data-install]").text()).toBe("Download and install");
	});

	it("follows the download, then reloads when the new version answers", async () => {
		const w = await open();
		let fail = (_: Error) => {};
		answers["updates.install"] = () =>
			new Promise((_, reject) => (fail = reject));
		await w.get("[data-install]").trigger("click");
		answers["updates.status"] = () => ({
			...offer,
			busy: true,
			phase: "downloading",
			receivedBytes: 42 * MB,
		});
		await tick();
		expect(w.get('[role="progressbar"]').attributes("aria-valuenow")).toBe(
			"42",
		);
		expect(w.text()).toContain("42 MB of 100 MB (42%)");
		expect(w.get("[data-install]").attributes("disabled")).toBeDefined();
		// The restart cuts the connection, which is not an error.
		answers["updates.status"] = lost;
		fail(new TypeError("Failed to fetch"));
		await tick();
		expect(w.get("[data-phase]").attributes("data-phase")).toBe("restarting");
		expect(w.find('[role="alert"]').exists()).toBe(false);
		expect(reload).not.toHaveBeenCalled();
		answers["updates.status"] = () => ({ ...offer, installed: "1.1.0" });
		await tick();
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("shows why an install failed, and stops following", async () => {
		const w = await open();
		answers["updates.install"] = () => {
			throw new ApiError(400, "update-failed", "Download failed");
		};
		await w.get("[data-install]").trigger("click");
		await flushPromises();
		expect(w.get('[role="alert"]').text()).toBe("Download failed");
		calls.length = 0;
		await tick();
		expect(calls).toEqual([]);
		expect(w.get("[data-install]").attributes("disabled")).toBeUndefined();
	});

	it("picks up an install already under way when opened", async () => {
		const w = await open({ ...offer, busy: true, phase: "installing" });
		expect(w.get("[data-phase]").attributes("data-phase")).toBe("installing");
		answers["updates.status"] = () => ({ ...offer, installed: "1.1.0" });
		await tick();
		expect(reload).toHaveBeenCalled();
	});

	it("skips a version, which can still be installed, and takes it back", async () => {
		const w = await open();
		answers["updates.skip"] = (a) => ({
			...offer,
			skipped: (a as { skip: boolean }).skip,
		});
		await w.get("[data-skip]").trigger("click");
		await flushPromises();
		expect(calls.at(-1)).toEqual({
			name: "updates.skip",
			args: { version: "1.1.0", skip: true },
		});
		expect(w.text()).toContain("This version is skipped");
		expect(w.get("[data-install]").attributes("disabled")).toBeUndefined();
		await w.get("[data-skip]").trigger("click");
		await flushPromises();
		expect(calls.at(-1)!.args).toEqual({ version: "1.1.0", skip: false });
	});
});

describe("waiting for a restart", () => {
	it("reloads only after the hub has been away, or when it asks to sign in", async () => {
		const r = useRestart(reload);
		answers.session = () => ({});
		r.reloadWhenBack();
		await tick();
		expect(reload).not.toHaveBeenCalled();
		answers.session = () => {
			throw new ApiError(502, "http", "Bad gateway");
		};
		await tick();
		expect(r.away.value).toBe(true);
		answers.session = () => {
			throw new ApiError(401, "not-signed-in", "Sign in first");
		};
		await tick();
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it("gives up when no restart comes", async () => {
		const r = useRestart(reload);
		answers.session = () => ({});
		r.reloadWhenBack();
		await vi.advanceTimersByTimeAsync(6 * 60_000);
		expect(r.following.value).toBe(false);
		expect(reload).not.toHaveBeenCalled();
	});
});
