/**
 * The hub's media sound path (`settings.core` `audioProcessing`, set on the admin remote): the
 * hub's own media elements play through one Web Audio graph, a boost and then a limiter, so music
 * normalised well below full scale can reach the timer's loudness without clipping. Audio casts,
 * the hub player and the Media and Watch players join it; the timer, the doorbell and web apps
 * do not.
 *
 * An element joins when it starts to play, and only once the audio context runs: where the
 * context cannot start (a browser without a gesture yet), the element plays as before, without
 * the boost.
 *
 * Loudness (ADR-036): each element has its own gain of the hub's Media volume times its source
 * instance's level adjustment, before the boost. An element that has not joined uses `volume`
 * instead, at most 1. Callers never set the element's volume themselves; mute stays theirs.
 */
import {
	type AudioProcessing,
	audioProcessingOf,
	DEFAULT_AUDIO_PROCESSING,
	volumeGain,
} from "@skyhold/core";
import { computed, onBeforeUnmount, watch, type Ref } from "vue";
import { useCoreState } from "./bridge/useCore";

interface Graph {
	ctx: AudioContext;
	gain: GainNode;
	limiter: DynamicsCompressorNode;
	/** Whether the gain feeds the limiter (else straight to the output). */
	limited: boolean | null;
}

/** How long to wait for the audio context to start before playing without the boost. */
const RESUME_WAIT_MS = 500;
/** Smoothing for a changed level, so a change does not click. */
const RAMP_S = 0.05;

let graph: Graph | null = null;
let processing: AudioProcessing = DEFAULT_AUDIO_PROCESSING;
/**
 * An element routed once stays routed for its life (Web Audio allows one source per element), so
 * leaving only disconnects it and joining again reconnects the same source and its gain.
 */
interface Routed {
	source: MediaElementAudioSourceNode;
	gain: GainNode;
}
let sources = new WeakMap<HTMLMediaElement, Routed>();
/** Each element's loudness, 0 to 2: Media volume times level adjustment. */
const levels = new WeakMap<HTMLMediaElement, number>();

/** The instance an instance-prefixed id belongs to (`jellyfin/123` is `jellyfin`). */
export function instanceOf(id: string | null | undefined): string | null {
	if (!id) return null;
	const at = id.indexOf("/");
	return at > 0 ? id.slice(0, at) : null;
}

/** Media volume (0-100, on the cubic volume curve) times a level adjustment (25-200 %). */
export const loudness = (media: number, level: number): number =>
	volumeGain(media) * Math.max(0, level / 100);

/** Put an element's loudness on its gain when routed, else on its volume. */
function setLoudness(el: HTMLMediaElement): void {
	const value = levels.get(el) ?? 1;
	const routed = sources.get(el);
	if (routed && graph) {
		routed.gain.gain.setTargetAtTime(value, graph.ctx.currentTime, RAMP_S);
		el.volume = 1;
	} else el.volume = Math.min(1, value);
}

export const dbToGain = (db: number): number => 10 ** (db / 20);

function build(): Graph | null {
	const Ctor = globalThis.AudioContext;
	if (!Ctor) return null;
	try {
		const ctx = new Ctor({ latencyHint: "playback" });
		const gain = ctx.createGain();
		const limiter = ctx.createDynamicsCompressor();
		limiter.connect(ctx.destination);
		const g: Graph = { ctx, gain, limiter, limited: null };
		apply(g, processing);
		return g;
	} catch {
		return null;
	}
}

/** Set the graph to the settings: levels ramp; the limiter is bypassed when it is off. */
export function apply(g: Graph, p: AudioProcessing): void {
	const t = g.ctx.currentTime;
	g.gain.gain.setTargetAtTime(dbToGain(p.gainDb), t, RAMP_S);
	const l = p.limiter;
	g.limiter.threshold.setValueAtTime(l.thresholdDb, t);
	g.limiter.knee.setValueAtTime(l.kneeDb, t);
	g.limiter.ratio.setValueAtTime(l.ratio, t);
	g.limiter.attack.setValueAtTime(l.attackMs / 1000, t);
	g.limiter.release.setValueAtTime(l.releaseMs / 1000, t);
	if (g.limited !== l.enabled) {
		g.gain.disconnect();
		g.gain.connect(l.enabled ? g.limiter : g.ctx.destination);
		g.limited = l.enabled;
	}
}

function setProcessing(p: AudioProcessing): void {
	processing = p;
	if (graph) apply(graph, p);
}

async function running(ctx: AudioContext): Promise<boolean> {
	if (ctx.state === "running") return true;
	try {
		await Promise.race([
			ctx.resume(),
			new Promise((r) => setTimeout(r, RESUME_WAIT_MS)),
		]);
	} catch {
		// Not allowed to start: play without the boost.
	}
	return (ctx.state as AudioContextState) === "running";
}

/** Route an element through the graph; it plays directly when that cannot be done. */
async function join(el: HTMLMediaElement): Promise<void> {
	graph ??= build();
	if (!graph || !(await running(graph.ctx))) return;
	const known = sources.get(el);
	if (known) {
		known.gain.connect(graph.gain);
		setLoudness(el);
		return;
	}
	try {
		const source = graph.ctx.createMediaElementSource(el);
		const gain = graph.ctx.createGain();
		source.connect(gain);
		gain.connect(graph.gain);
		sources.set(el, { source, gain });
	} catch {
		// Already routed elsewhere, or not allowed: it plays directly.
	}
	setLoudness(el);
}

function leave(el: HTMLMediaElement): void {
	sources.get(el)?.gain.disconnect();
}

/**
 * Play `element` through the hub's media sound path while the caller is mounted, at the Media
 * volume times the level adjustment of the instance `source` names (ADR-036).
 */
export function useMediaSound(
	element: Ref<HTMLMediaElement | null>,
	source: () => string | null | undefined = () => null,
): void {
	const settings = useCoreState<{ audioProcessing?: unknown } | null>(
		"settings.core",
		null,
	);
	const audio = useCoreState<{ volumes?: { media?: number } } | null>(
		"settings.audio",
		null,
	);
	const instances = useCoreState<Record<string, { level?: number }> | null>(
		"plugins.instances",
		null,
	);
	const value = computed(() => {
		const id = source();
		return loudness(
			audio.value?.volumes?.media ?? 100,
			(id && instances.value?.[id]?.level) || 100,
		);
	});
	watch(
		[value, element],
		([v, el]) => {
			if (!el) return;
			levels.set(el, v);
			setLoudness(el);
		},
		{ immediate: true },
	);
	watch(
		() => settings.value?.audioProcessing,
		(raw) => setProcessing(audioProcessingOf(raw)),
		{ immediate: true, deep: true },
	);
	const onPlay = (e: Event) => void join(e.target as HTMLMediaElement);
	const stop = watch(
		element,
		(el, old) => {
			if (old) {
				old.removeEventListener("play", onPlay);
				leave(old);
			}
			if (!el) return;
			el.addEventListener("play", onPlay);
			if (!el.paused) void join(el);
		},
		{ immediate: true },
	);
	onBeforeUnmount(() => {
		stop();
		const el = element.value;
		if (!el) return;
		el.removeEventListener("play", onPlay);
		leave(el);
	});
}

/** For tests: forget the graph and the routed elements. */
export function resetMediaSound(): void {
	sources = new WeakMap();
	void graph?.ctx.close().catch(() => {});
	graph = null;
	processing = DEFAULT_AUDIO_PROCESSING;
}
