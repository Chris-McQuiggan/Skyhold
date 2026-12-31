/**
 * What the voice satellite does, from its own interface for lights and buttons (ADR-048): version 1
 * of Linux Voice Assistant's peripheral API, which its makers have frozen. Its events become the
 * core's `SatelliteReport`. It keeps connecting until it is closed.
 *
 * Two of its events mean more than one thing. `idle` ends an exchange, or the ringing of its timers,
 * so it ends the ringing only when nothing else was going on. `tts_finished` says nothing about what
 * comes next, and another event always follows, so it is left out.
 */
import type { SatelliteReport } from "@skyhold/core";
import { connectText, type TextSocket } from "./websocket";

/** After a touch it plays a sound before it listens: the panel answers at once. */
const BEGINS_MS = 5_000;
const RETRY_MS = [500, 1_000, 2_000, 5_000];

const OFFLINE: SatelliteReport = {
	ready: false,
	muted: false,
	state: "idle",
	ringing: false,
};

export interface SatelliteInterface {
	send(command: "stop_pipeline" | "stop_timer_ringing"): void;
	listen(): void;
	mute(muted: boolean): void;
	/** Whether someone has begun to speak since it listens again; undefined when not known. */
	speech(begun: boolean | undefined): void;
	close(): void;
}

export interface InterfaceEvents {
	report(report: SatelliteReport): void;
	/** It rang, and someone stopped it. */
	stopped(): void;
	/** A new connection to it: it may have started again, and its sound with it. */
	connected(): void;
	/** The connection to it is gone, or was never made. */
	lost(): void;
}

interface Message {
	event?: unknown;
	data?: Record<string, unknown>;
}

const text = (value: unknown) =>
	typeof value === "string" && value.trim() ? value.trim() : undefined;

export function satelliteInterface(
	socketPath: string,
	on: InterfaceEvents,
	log: (message: string) => void = () => {},
): SatelliteInterface {
	let now: SatelliteReport = { ...OFFLINE };
	/** This exchange began with the wake word or a touch, not by itself after a reply. */
	let woken = false;
	/** It stopped ringing by itself, as nobody came. */
	let gaveUp = false;
	let socket: TextSocket | null = null;
	let closed = false;
	let attempts = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let begun: ReturnType<typeof setTimeout> | undefined;

	const set = (patch: Partial<SatelliteReport>) => {
		now = { ...now, ...patch };
		for (const key of ["again", "speech", "heard", "said"] as const)
			if (now[key] === undefined) delete now[key];
		on.report(now);
	};
	const over = {
		state: "idle",
		again: undefined,
		speech: undefined,
	} as const;
	const begins = {
		...over,
		state: "listening",
		heard: undefined,
		said: undefined,
		ringing: false,
	} as const;

	function take({ event, data = {} }: Message): void {
		clearTimeout(begun);
		switch (event) {
			case "snapshot":
				woken = false;
				return set({
					...OFFLINE,
					...over,
					ready: data.ha_connected === true,
					muted: data.muted === true,
				});
			case "wake_word_detected":
				woken = true;
				return set(begins);
			case "listening":
				if (woken)
					return set(now.state === "listening" ? { ringing: false } : begins);
				// What was said stays: it is what people answer.
				return set({
					state: "listening",
					again: true,
					speech: undefined,
					heard: undefined,
				});
			case "stt_text":
				return set({ heard: text(data.text), said: undefined });
			case "thinking":
				return set({ ...over, state: "thinking" });
			case "tts_text":
				return set({ said: text(data.text) });
			case "tts_speaking":
				woken = false;
				return set({ ...over, state: "speaking" });
			case "idle": {
				const rang = now.ringing && now.state === "idle";
				const stopped = rang && !gaveUp;
				gaveUp = false;
				woken = false;
				set({ ...over, ...(rang ? { ringing: false } : {}) });
				if (stopped) on.stopped();
				return;
			}
			case "timer_ringing":
				gaveUp = false;
				return set({ ringing: true });
			case "timer_auto_stopped":
				gaveUp = true;
				return;
			case "muted": {
				const muted = data.muted !== false;
				return set({ muted, ...(muted ? over : {}) });
			}
			case "disconnected":
				return set({ ...over, ready: false });
			case "zeroconf":
			case "lva_status":
				if (data.status === "connected") set({ ready: true });
				return;
		}
	}

	function connect(): void {
		socket = connectText(
			{ socketPath, path: "/v1" },
			{
				open: () => {
					attempts = 0;
					on.connected();
				},
				text: (raw) => {
					let message: unknown;
					try {
						message = JSON.parse(raw);
					} catch {
						return;
					}
					if (message && typeof message === "object") take(message);
				},
				close: (why) => {
					socket = null;
					if (closed) return;
					on.lost();
					if (why && attempts === 0)
						log(`The voice satellite cannot be reached: ${why.message}`);
					set({ ...OFFLINE, ...over, heard: undefined, said: undefined });
					timer = setTimeout(
						connect,
						RETRY_MS[Math.min(attempts++, RETRY_MS.length - 1)],
					);
				},
			},
		);
	}
	const send = (command: string) => socket?.send(JSON.stringify({ command }));
	connect();

	return {
		send,
		listen: () => {
			send("start_listening");
			if (!now.ready || now.muted) return;
			woken = true;
			const ringing = now.ringing;
			set({ ...begins, ringing });
			clearTimeout(begun);
			begun = setTimeout(() => {
				woken = false;
				set(over);
			}, BEGINS_MS);
		},
		mute: (muted) => send(muted ? "mute_mic" : "unmute_mic"),
		speech: (begun) => {
			if (now.again && now.state === "listening") set({ speech: begun });
		},
		close: () => {
			closed = true;
			clearTimeout(timer);
			clearTimeout(begun);
			socket?.close();
		},
	};
}
