/** A gain node that says how loud it is while it plays straight to `speakers`. */
export function fakeGain(speakers: unknown, hear: (level: number) => void) {
	let level = 1;
	let last = false;
	const set = (v: number) => {
		level = v;
		if (last) hear(v);
	};
	return {
		gain: {
			set value(v: number) {
				set(v);
			},
			setTargetAtTime: set,
			setValueAtTime: () => {},
			linearRampToValueAtTime: () => {},
			exponentialRampToValueAtTime: () => {},
		},
		connect: (node: unknown) => {
			last = node === speakers;
			set(level);
			return node;
		},
		disconnect: () => {},
	};
}
