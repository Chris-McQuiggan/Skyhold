/**
 * Whether someone has begun to speak (ADR-048), from what the microphone hears: something that stands
 * out from the room and goes on for a moment. It would rather take a noise for speech than cut
 * someone off, since all it decides is that nobody is there.
 */

export const SPEECH_RATE = 16_000;
const FRAME = SPEECH_RATE / 50;
/** A quiet room, about −60 dB of full scale: what is below this is never speech. */
const QUIET = 0.001;
/** About 8 dB over the room. */
const STANDS_OUT = 2.5;
/** This many of the last frames, of 20 ms each. */
const WITHIN = 12;
const ENOUGH = 6;
/** The room is what the quieter of the last frames sound like. */
const ROOM_FRAMES = 100;

/** Give it 16-bit mono samples as they arrive; true from when someone begins to speak. */
export function speechDetector(): (samples: Buffer) => boolean {
	let rest = Buffer.alloc(0);
	let begun = false;
	const levels: number[] = [];
	const recent: boolean[] = [];
	return (samples) => {
		rest = Buffer.concat([rest, samples]);
		while (!begun && rest.length >= FRAME * 2) {
			let sum = 0;
			for (let i = 0; i < FRAME; i++) {
				const v = rest.readInt16LE(i * 2) / 32768;
				sum += v * v;
			}
			rest = rest.subarray(FRAME * 2);
			const level = Math.sqrt(sum / FRAME);
			levels.push(level);
			if (levels.length > ROOM_FRAMES) levels.shift();
			const room = [...levels].sort((a, b) => a - b)[
				Math.floor(levels.length / 5)
			]!;
			recent.push(level > Math.max(QUIET, room * STANDS_OUT));
			if (recent.length > WITHIN) recent.shift();
			begun = recent.filter(Boolean).length >= ENOUGH;
		}
		if (begun) rest = Buffer.alloc(0);
		return begun;
	};
}
