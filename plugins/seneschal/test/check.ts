/**
 * What Seneschal checks of a message: its JSON Schemas (`surface/schema.json`), and what they
 * cannot say. The files in `surface/` are copies from its repository, under its licence there.
 */
import common from "./surface/common.json" with { type: "json" };
import schema from "./surface/schema.json" with { type: "json" };

type Schema = Record<string, unknown>;
type Fields = Record<string, unknown>;
const DEFS = schema.$defs as Record<string, Schema>;

const isFields = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const IS: Record<string, (value: unknown) => boolean> = {
	object: isFields,
	array: Array.isArray,
	string: (v) => typeof v === "string",
	boolean: (v) => typeof v === "boolean",
	number: (v) => typeof v === "number",
	integer: Number.isInteger,
	null: (v) => v === null,
};
const size = (value: unknown) =>
	typeof value === "string" || Array.isArray(value) ? value.length : NaN;

/** Each keyword of the schemas: what is wrong with a value by it. One not here is an error. */
const KEYWORDS: Record<
	string,
	(rule: never, value: unknown, at: string, all: Schema) => string[]
> = {
	$ref: (ref: string, v, at) => problems(DEFS[ref.split("/").at(-1)!]!, v, at),
	type: (type: string, v, at) => (IS[type]!(v) ? [] : [`${at} is no ${type}`]),
	const: (one, v, at) => (v === one ? [] : [`${at} is not ${String(one)}`]),
	enum: (any: unknown[], v, at) =>
		any.includes(v) ? [] : [`${at} is ${JSON.stringify(v)}`],
	pattern: (pattern: string, v, at) =>
		typeof v !== "string" || new RegExp(pattern, "u").test(v)
			? []
			: [`${at} is "${v}"`],
	anyOf: (any: Schema[], v, at) =>
		any.some((one) => !problems(one, v, at).length)
			? []
			: [`${at} fits nothing`],
	minLength: (n: number, v, at) =>
		typeof v === "string" && v.length < n ? [`${at} is too short`] : [],
	maxLength: (n: number, v, at) =>
		typeof v === "string" && v.length > n ? [`${at} is too long`] : [],
	minItems: (n: number, v, at) => (size(v) < n ? [`${at} has too few`] : []),
	maxItems: (n: number, v, at) => (size(v) > n ? [`${at} has too many`] : []),
	maxProperties: (n: number, v, at) =>
		isFields(v) && Object.keys(v).length > n ? [`${at} has too many`] : [],
	minimum: (n: number, v, at) => (Number(v) < n ? [`${at} is too low`] : []),
	maximum: (n: number, v, at) => (Number(v) > n ? [`${at} is too high`] : []),
	exclusiveMinimum: (n: number, v, at) =>
		Number(v) <= n ? [`${at} is too low`] : [],
	required: (names: string[], v, at) =>
		names
			.filter((n) => isFields(v) && !(n in v))
			.map((n) => `${at} has no ${n}`),
	items: (item: Schema, v, at) =>
		Array.isArray(v)
			? v.flatMap((x, i) => problems(item, x, `${at}[${i}]`))
			: [],
	properties: (named: Record<string, Schema>, v, at) =>
		isFields(v)
			? Object.entries(named).flatMap(([name, one]) =>
					name in v ? problems(one, v[name], `${at}.${name}`) : [],
				)
			: [],
	additionalProperties: (one: Schema | boolean, v, at, all) =>
		isFields(v) && typeof one === "object"
			? Object.entries(v).flatMap(([name, x]) =>
					name in ((all.properties as object | undefined) ?? {})
						? []
						: problems(one, x, `${at}.${name}`),
				)
			: [],
	default: () => [],
	description: () => [],
	title: () => [],
};

function problems(rules: Schema, value: unknown, at: string): string[] {
	return Object.entries(rules).flatMap(([keyword, rule]) => {
		const check = KEYWORDS[keyword];
		if (!check) throw new Error(`No check for ${keyword}`);
		return check(rule as never, value, at, rules);
	});
}

/** What is wrong with a message by its schema; and a field that the schema does not know. */
export function schemaProblems(name: string, message: unknown): string[] {
	const known = (DEFS[name]!.properties ?? {}) as Fields;
	const extra = Object.keys(message as Fields).filter((k) => !(k in known));
	return [
		...problems(DEFS[name]!, message, name),
		...extra.map((k) => `${name} has an unknown ${k}`),
	];
}

export interface Outcome {
	key: string;
	facts?: Record<string, string>;
	lines: Record<string, string>;
}
export interface Command {
	id: string;
	outcomes?: Outcome[];
	/** It is told who asked. */
	person?: boolean;
}
export interface Said {
	outcome?: string;
	facts?: Record<string, unknown>;
}
export interface Value {
	value: string;
	names: string[];
}
/** The answer to a request, as it came. */
export interface Answer extends Said {
	status: string;
	argument?: string;
	choices?: Value[];
}

interface Reply {
	key: string;
	facts?: Record<string, { type: string; optional?: boolean }>;
}
interface Action {
	id: string;
	arguments?: Record<string, string>;
}
export const ACTIONS = new Map(
	(common.actions as Action[]).map((a) => [a.id, a]),
);
const REPLIES = new Map((common.replies as Reply[]).map((r) => [r.key, r]));

/** Names that the characters can say, and people too. */
export const nameProblems = (values: Value[]) =>
	values
		.filter(
			({ names }) =>
				!names.length || names.some((n) => !n.trim() || n.length > 100),
		)
		.map(({ value }) => `${value} has a name that will not do`);

/**
 * One of Seneschal's own requests, by its id alone, and whether it needs to know who asked; and
 * outcomes in the client's namespace.
 */
export function commandProblems({ id, outcomes = [], ...more }: Command) {
	return [
		...(ACTIONS.has(id) ? [] : [`${id} is none of Seneschal's`]),
		...Object.keys(more)
			.filter((k) => k !== "person")
			.map((k) => `${id} says ${k} itself`),
		...outcomes.flatMap(({ key, lines }) => [
			...(key.startsWith("skyhold.") ? [] : [`${key} is not Skyhold's`]),
			...(lines.en ? [] : [`${key} has no English`]),
			...Object.entries(lines)
				.filter(
					([locale, line]) =>
						!line || line.length > 500 || !/^[a-z]{2}$/.test(locale),
				)
				.map(([locale]) => `${key} has a bad line for ${locale}`),
		]),
	];
}

const isWord = (value: unknown) => typeof value === "string" && value !== "";
/** What each kind of fact may be. */
const FACTS: Record<string, (value: unknown) => boolean> = {
	text: isWord,
	count: (v) => Number.isInteger(v) && Number(v) >= 0,
	duration: (v) => typeof v === "number" && v > 0,
	list: (v) =>
		Array.isArray(v) && v.length > 0 && v.length <= 100 && v.every(isWord),
};

/** An outcome that the characters can word, with the facts it has. */
export function saidProblems(command: Command, { outcome, facts = {} }: Said) {
	if (outcome === undefined)
		return Object.keys(facts).length ? [`${command.id}: facts of nothing`] : [];
	const own = command.outcomes?.find((o) => o.key === outcome);
	const has: NonNullable<Reply["facts"]> =
		REPLIES.get(outcome)?.facts ??
		Object.fromEntries(
			Object.entries(own?.facts ?? {}).map(([name, type]) => [name, { type }]),
		);
	if (!own && !REPLIES.has(outcome))
		return [`${command.id}: nobody has words for ${outcome}`];
	return [
		...Object.entries(has)
			.filter(([name, { optional }]) => !optional && !(name in facts))
			.map(([name]) => `${outcome} has no ${name}`),
		...Object.entries(facts)
			.filter(([name, value]) => !FACTS[has[name]?.type ?? ""]?.(value))
			.map(([name]) => `${outcome} has a bad ${name}`),
	];
}

/** All that is wrong with the answer to a request: also a question that nobody can answer. */
export function answerProblems(command: Command, answer: Answer) {
	const { status, argument, choices = [] } = answer;
	const problems = [
		...schemaProblems("CommandResult", answer),
		...saidProblems(command, answer),
	];
	if (status !== "ask")
		return argument === undefined && !choices.length
			? problems
			: [...problems, `${command.id} asks without asking`];
	const takes = ACTIONS.get(command.id)?.arguments?.[argument ?? ""];
	return [
		...problems,
		...(takes?.startsWith("string") ? [] : [`It takes no ${argument}`]),
		...(choices.length > 1 ? [] : [`${command.id} asks about one thing`]),
		...(new Set(choices.map((c) => c.value)).size === choices.length
			? []
			: [`${command.id} asks about the same thing twice`]),
		...nameProblems(choices),
	];
}
