/**
 * What people call something, against what it is called: a recipe that someone asked for by voice,
 * as speech recognition wrote it down, or as they typed it. Case, accents, punctuation and small
 * words make no difference, nor does one or several ("leeks", "leek"), nor whether a word is written
 * as two ("cheese cake"). Failing that, a word may be spelled a little differently ("lasagna").
 *
 * One and several are told apart by the rules of English. In other languages they do no harm: both
 * sides are treated alike.
 */

/** Words that say nothing about which one is meant. */
const SMALL = new Set("a an and for in my of our some the with".split(" "));

/** Letters that are more than a letter with an accent. */
const LETTERS: Record<string, string> = {
	ß: "ss",
	æ: "ae",
	œ: "oe",
	ø: "o",
	ł: "l",
};

/** What someone called something, without the small word before it: "a pie" is "pie". */
export const bareName = (said: string): string =>
	said.trim().replace(/^(?:(?:an?|my|our|some|the)\s+)+(?=\S)/i, "");

/** The words of a name that tell which it is, without case, accents and punctuation. */
export function wordsOf(name: string): string[] {
	const words = name
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\p{M}'’]/gu, "")
		.replace(/[ßæœøł]/g, (letter) => LETTERS[letter]!)
		.replaceAll("&", " and ")
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
	const telling = words.filter((word) => !SMALL.has(word));
	return telling.length ? telling : words;
}

/** The same for one and for several of a thing. It need not be a word: "cookies" gives "cooky". */
function one(word: string): string {
	if (word.length < 4 || /(?:ss|us|is)$/.test(word)) return word;
	if (/^.ies$/.test(word)) return word.slice(0, -1); // pies
	return word
		.replace(/ies?$/, "y") // berries, cookies
		.replace(/(lea|loa|hal|cal)ves$/, "$1f")
		.replace(/(o|ch|sh|x|ss|zz)es?$/, "$1") // tomatoes, radishes
		.replace(/s$/, "");
}

/** The letters that begin a word whether it is one or several, for looking it up in a text. */
export function stemOf(word: string): string {
	const stem = one(word).replace(/y$|(?<=lea|loa|hal|cal)f$/, "");
	return stem.length < 3 ? word : stem;
}

type Same = (a: string, b: string) => boolean;

const equal: Same = (a, b) => a === b;

/**
 * Spelled so much alike that one is taken for the other. More may differ between the same consonants
 * ("bolognaise") than elsewhere, where a letter soon makes another word: "chickpea" is not "chicken".
 */
const alike: Same = (a, b) => {
	const length = Math.max(a.length, b.length);
	const most =
		consonants(a) === consonants(b)
			? Math.floor(length / 4)
			: Number(length > 4);
	return a[0] === b[0] && edits(a, b) <= most;
};

const consonants = (word: string) =>
	word.replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1");

/** How many letters to add, leave out or change to make one word of another. */
function edits(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, n) => n);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++)
			next[j] = Math.min(
				row[j]! + 1,
				next[j - 1]! + 1,
				row[j - 1]! + Number(a[i - 1] !== b[j - 1]),
			);
		row = next;
	}
	return row[b.length]!;
}

/** Each two words next to each other as one. */
const joined = (words: string[]) =>
	words.slice(1).map((word, n) => words[n]! + word);

/** Whether all of these words are among those, also where only one side writes two as one. */
function among(these: string[], those: string[], same: Same): boolean {
	const all = [...those, ...joined(those)];
	const pairs = joined(these).map((pair) => those.some((w) => same(pair, w)));
	return these.every(
		(word, n) => pairs[n] || pairs[n - 1] || all.some((w) => same(word, w)),
	);
}

/**
 * The things that someone may mean by a name, the closest kind of match only: those called just
 * that, else those whose names have all its words, else the same with words spelled much alike. None
 * if none fits.
 */
export function meantBy<T>(
	said: string,
	things: readonly T[],
	nameOf: (thing: T) => string,
): T[] {
	const keys = (name: string) => wordsOf(name).map(one);
	const words = keys(said);
	if (!words.length) return [];
	const named = things.map((thing) => ({ thing, name: keys(nameOf(thing)) }));
	for (const same of [equal, alike]) {
		const found = named.filter(({ name }) => among(words, name, same));
		const just = found.filter(({ name }) => among(name, words, same));
		if (found.length)
			return (just.length ? just : found).map(({ thing }) => thing);
	}
	return [];
}
