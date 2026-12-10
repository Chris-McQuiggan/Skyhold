/**
 * Trying kiosk settings with an automatic revert (ADR-032). A change is written with
 * the last confirmed file kept aside, and the kiosk restarts. The hub reports what sway shows once
 * it is up (`kiosk.report`); the administrator then has a while to keep the change
 * (`kiosk.confirm`). If the hub does not report back, or nobody confirms in time, the kept file is
 * put back and the kiosk restarts again. The outcome stays, with the reason, what changed, what the
 * hub saw and, when the hub did not start, the kiosk's last journal lines.
 *
 * The state lives in the helper's own directory, so a trial survives the helper exiting; the
 * helper stays running while one is open.
 */
import {
	chmod,
	readFile,
	rename,
	rm,
	writeFile,
	mkdir,
} from "node:fs/promises";
import { join } from "node:path";
import {
	checkKioskPatch,
	parseKioskEnv,
	renderKioskEnv,
	scanDrm,
} from "./kiosk";
import {
	KIOSK_EDITABLE,
	KIOSK_READ_ONLY,
	TRANSFORMS,
	type KioskChange,
	type KioskObserved,
	type KioskOutcome,
	type KioskStatus,
	type KioskTrial,
} from "./protocol";

export const KIOSK_UNIT = "skyhold-kiosk.service";
/** Present in the helper's directory while a trial is open. */
export const KIOSK_TRIAL_OPEN = "kiosk-trial.open";
/** How long the hub has to start and report after a change. */
export const START_WINDOW_MS = 90_000;
/** How long the administrator then has to keep it (a restart signs them out). */
export const CONFIRM_WINDOW_MS = 120_000;
const JOURNAL_LINES = 8;

export interface KioskPaths {
	/** `/etc/skyhold/kiosk.env` */
	env: string;
	/** The helper's root-only directory. */
	store: string;
	/** `/sys/class/drm` */
	drm: string;
}

export interface KioskTrialDeps {
	run: (
		command: string,
		args: string[],
		options?: { timeoutMs?: number },
	) => Promise<{ code: number; stdout: string; stderr: string }>;
	paths: KioskPaths;
	now: () => number;
	log: (message: string) => void;
	/** Timers, replaceable in tests. */
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
	/** Delay before restarting the kiosk, so the reply gets out first. */
	restartDelayMs?: number;
}

export class KioskError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "KioskError";
	}
}

interface Saved {
	trial: (KioskTrial & { goodAbsent: boolean }) | null;
	last: KioskOutcome | null;
}

const OBSERVED_KEYS = [
	"output",
	"found",
	"active",
	"mode",
	"scale",
	"transform",
] as const;

/** The hub's report, checked field by field (the helper takes no free text from the hub). */
function checkObserved(raw: unknown, at: number): KioskObserved {
	const o = raw as Record<string, unknown> | null;
	const bad = () => {
		throw new KioskError("invalid-args", "observed is not a valid report");
	};
	if (!o || typeof o !== "object" || Array.isArray(o)) bad();
	for (const k of Object.keys(o!))
		if (!(OBSERVED_KEYS as readonly string[]).includes(k)) bad();
	const str = (v: unknown, re: RegExp) =>
		v === null || v === undefined
			? null
			: typeof v === "string" && re.test(v)
				? v
				: bad();
	const output = str(o!.output, /^[A-Za-z0-9-]{1,32}$/);
	const mode = str(
		o!.mode,
		/^[0-9]{2,5}x[0-9]{2,5}(@[0-9]{1,3}(\.[0-9]{1,3})?Hz)?$/,
	);
	const transform = str(
		o!.transform,
		new RegExp(`^(${TRANSFORMS.join("|")})$`),
	);
	const scale =
		o!.scale === null || o!.scale === undefined
			? null
			: typeof o!.scale === "number" && o!.scale > 0 && o!.scale <= 10
				? o!.scale
				: bad();
	if (typeof o!.found !== "boolean" || typeof o!.active !== "boolean") bad();
	return {
		output: output ?? null,
		found: o!.found as boolean,
		active: o!.active as boolean,
		mode: mode ?? null,
		scale: scale ?? null,
		transform: transform ?? null,
		at,
	};
}

export function createKioskTrials(d: KioskTrialDeps) {
	const setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
	const clearTimer =
		d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
	const statePath = join(d.paths.store, "kiosk-trial.json");
	const goodPath = join(d.paths.store, "kiosk.env.good");
	const openPath = join(d.paths.store, KIOSK_TRIAL_OPEN);
	let timer: unknown = null;

	async function load(): Promise<Saved> {
		try {
			const s = JSON.parse(await readFile(statePath, "utf8")) as Saved;
			return { trial: s.trial ?? null, last: s.last ?? null };
		} catch {
			return { trial: null, last: null };
		}
	}
	async function save(s: Saved): Promise<void> {
		await mkdir(d.paths.store, { recursive: true, mode: 0o700 });
		await writeFile(`${statePath}.tmp`, JSON.stringify(s), { mode: 0o600 });
		await rename(`${statePath}.tmp`, statePath);
		// The kiosk unit starts the helper when this exists, so a trial open across a reboot is
		// still reverted even if the hub cannot start (skyhold-kiosk.service ExecStartPre).
		if (s.trial) await writeFile(openPath, "", { mode: 0o600 });
		else await rm(openPath, { force: true });
	}
	const readEnv = () =>
		readFile(d.paths.env, "utf8").then(
			(text) => ({ exists: true, text }),
			() => ({ exists: false, text: "" }),
		);
	/** Write kiosk.env as root:root 0644 (the unit's UMask would make it 0600). */
	async function writeEnv(text: string): Promise<void> {
		const tmp = `${d.paths.env}.skyhold-tmp`;
		await writeFile(tmp, text);
		await chmod(tmp, 0o644);
		await rename(tmp, d.paths.env);
	}
	function restartKiosk(): void {
		setTimer(() => {
			void d
				.run("systemctl", ["restart", "--no-block", KIOSK_UNIT])
				.then((r) => {
					if (r.code !== 0) d.log(`kiosk restart failed: ${r.stderr.trim()}`);
				});
		}, d.restartDelayMs ?? 500);
	}
	function arm(trial: KioskTrial): void {
		if (timer !== null) clearTimer(timer);
		timer = setTimer(
			() => {
				timer = null;
				void revert(
					trial.phase === "starting" ? "not-started" : "not-confirmed",
				).catch((e) => d.log(`kiosk revert failed: ${(e as Error).message}`));
			},
			Math.max(0, trial.deadline - d.now()),
		);
	}
	function disarm(): void {
		if (timer !== null) clearTimer(timer);
		timer = null;
	}

	/** The kiosk unit's last lines since the trial began: why it did not start. */
	async function journalSince(at: number): Promise<string[]> {
		const r = await d.run("journalctl", [
			"-u",
			KIOSK_UNIT,
			`--since=@${Math.floor(at / 1000)}`,
			`--lines=${JOURNAL_LINES}`,
			"--output=cat",
			"--no-pager",
			"--quiet",
		]);
		if (r.code !== 0) return [];
		return r.stdout
			.split("\n")
			.map((l) => l.trim().slice(0, 200))
			.filter(Boolean)
			.slice(-JOURNAL_LINES);
	}

	async function revert(reason: KioskOutcome["reason"]): Promise<KioskOutcome> {
		disarm();
		const s = await load();
		const t = s.trial;
		if (!t) throw new KioskError("no-trial", "No kiosk change is being tried");
		let result: KioskOutcome["result"] = "reverted";
		let message: string | undefined;
		try {
			if (t.goodAbsent) await rm(d.paths.env, { force: true });
			else await writeEnv(await readFile(goodPath, "utf8"));
			await rm(goodPath, { force: true });
		} catch (e) {
			result = "revert-failed";
			message = (e as Error).message.slice(0, 300);
		}
		const outcome: KioskOutcome = {
			result,
			reason,
			at: d.now(),
			startedAt: t.startedAt,
			changes: t.changes,
			...(t.observed ? { observed: t.observed } : {}),
			...(reason === "not-started"
				? { journal: await journalSince(t.startedAt).catch(() => []) }
				: {}),
			...(message ? { message } : {}),
		};
		await save({ trial: null, last: outcome });
		d.log(`kiosk settings ${result} (${reason})`);
		if (result === "reverted") restartKiosk();
		return outcome;
	}

	return {
		/** A trial is open: the helper must not exit while it waits. */
		pending: () => timer !== null,

		/** After the helper starts: carry on with an open trial, or revert one that is overdue. */
		async resume(): Promise<void> {
			const s = await load();
			if (s.trial) arm(s.trial);
		},

		async status(): Promise<KioskStatus> {
			const [env, s, cards] = await Promise.all([
				readEnv(),
				load(),
				scanDrm(d.paths.drm),
			]);
			const trial = s.trial ? (({ goodAbsent: _, ...t }) => t)(s.trial) : null;
			return {
				path: d.paths.env,
				exists: env.exists,
				values: parseKioskEnv(env.text),
				editable: [...KIOSK_EDITABLE],
				readOnly: [...KIOSK_READ_ONLY],
				cards,
				trial,
				last: s.last,
				startWindowMs: START_WINDOW_MS,
				confirmWindowMs: CONFIRM_WINDOW_MS,
			};
		},

		async try(args: Record<string, unknown> | undefined): Promise<KioskTrial> {
			const env = await readEnv();
			const s = await load();
			const cards = await scanDrm(d.paths.drm);
			const patch = checkKioskPatch(args?.set, parseKioskEnv(env.text), cards);
			// An open trial keeps the last confirmed file as the one to go back to.
			let goodText: string;
			let goodAbsent: boolean;
			if (s.trial) {
				goodAbsent = s.trial.goodAbsent;
				goodText = goodAbsent ? "" : await readFile(goodPath, "utf8");
			} else {
				goodAbsent = !env.exists;
				goodText = env.text;
				await mkdir(d.paths.store, { recursive: true, mode: 0o700 });
				await writeFile(goodPath, goodText, { mode: 0o600 });
			}
			const next = renderKioskEnv(env.text, patch);
			const before = parseKioskEnv(goodText);
			const after = parseKioskEnv(next);
			const changes: KioskChange[] = KIOSK_EDITABLE.filter(
				(k) => before[k] !== after[k],
			).map((k) => ({ key: k, from: before[k] ?? null, to: after[k] ?? null }));
			if (!changes.length) {
				// Back to the confirmed file: nothing to try any more.
				if (s.trial) {
					await revert("admin");
					throw new KioskError(
						"nothing-changed",
						"These are the confirmed settings; the change being tried was undone",
					);
				}
				await rm(goodPath, { force: true });
				throw new KioskError("nothing-changed", "Nothing would change");
			}
			await writeEnv(next);
			const now = d.now();
			const trial: KioskTrial = {
				startedAt: now,
				phase: "starting",
				deadline: now + START_WINDOW_MS,
				changes,
			};
			await save({ trial: { ...trial, goodAbsent }, last: s.last });
			arm(trial);
			d.log(`trying kiosk settings: ${changes.map((c) => c.key).join(", ")}`);
			restartKiosk();
			return trial;
		},

		async report(args: Record<string, unknown> | undefined) {
			const s = await load();
			if (!s.trial || s.trial.phase !== "starting")
				return { trial: s.trial ? s.trial.phase : null };
			const observed = checkObserved(args?.observed, d.now());
			const trial = {
				...s.trial,
				phase: "waiting" as const,
				deadline: d.now() + CONFIRM_WINDOW_MS,
				observed,
			};
			await save({ trial, last: s.last });
			arm(trial);
			d.log("kiosk started with the settings being tried");
			return { trial: trial.phase };
		},

		async confirm(): Promise<KioskOutcome> {
			const s = await load();
			const t = s.trial;
			if (!t)
				throw new KioskError("no-trial", "No kiosk change is being tried");
			disarm();
			const outcome: KioskOutcome = {
				result: "kept",
				reason: "confirmed",
				at: d.now(),
				startedAt: t.startedAt,
				changes: t.changes,
				...(t.observed ? { observed: t.observed } : {}),
			};
			await rm(goodPath, { force: true });
			await save({ trial: null, last: outcome });
			d.log("kiosk settings kept");
			return outcome;
		},

		revert: () => revert("admin"),
	};
}
