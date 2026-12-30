/**
 * What the settings form's lists offer (`x-widget`, ADR-035): the panel's apps, or what a plugin's
 * `lookup` has to choose from (ADR-031). Each is asked for once for a whole form, however many of its
 * settings are chosen from it, and again when the administrator wants that.
 */
import type { LookupItem } from "@skyhold/sdk";
import type { OpArgs, WidgetsRead } from "@skyhold/shell/admin-contract";
import {
	inject,
	provide,
	reactive,
	shallowRef,
	type InjectionKey,
	type Reactive,
} from "vue";
import { op } from "./api";
import { useTypeName } from "./appNames";
import { saysText } from "./i18n";
import { message } from "./use";

export interface Found {
	items: LookupItem[];
	/** Something to know about them, such as why there are none. */
	notice: string;
	/** Why they could not be had. */
	error: string;
}

export interface Choices extends Found {
	busy: boolean;
	load(): Promise<void>;
}

const none = (error: string): Found => ({ items: [], notice: "", error });

/** What a plugin offers to choose from, or why it offers nothing. */
export async function lookUp(args: OpArgs<"plugins.lookup">): Promise<Found> {
	try {
		const r = await op("plugins.lookup", args);
		return r.ok
			? { items: r.items, notice: r.notice ?? "", error: "" }
			: none(saysText("says" in r ? r.says : undefined, r.message));
	} catch (e) {
		return none(message(e));
	}
}

/** The apps that people can open, by their names there. */
function useApps(): () => Promise<Found> {
	const types = shallowRef<WidgetsRead["types"]>([]);
	const typeName = useTypeName(() => types.value);
	return async () => {
		try {
			const widgets = await op("widgets.read");
			types.value = widgets.types;
			const items = widgets.configured
				.filter((w) => !w.hidden && !w.glanceOnly)
				.map(({ id, type, name }) => ({ id, name: name ?? typeName(type) }));
			return { items, notice: "", error: "" };
		} catch (e) {
			return none(message(e));
		}
	};
}

function choicesFrom(ask: () => Promise<Found>): Reactive<Choices> {
	const choices: Reactive<Choices> = reactive({
		...none(""),
		busy: false,
		async load() {
			choices.busy = true;
			Object.assign(choices, await ask());
			choices.busy = false;
		},
	});
	void choices.load();
	return choices;
}

/** The choices of a lookup's kind, or without one the panel's apps. */
type Offer = (kind?: string) => Reactive<Choices>;
const OFFER: InjectionKey<Offer> = Symbol("choices");

/** For a form: what its settings are chosen from. */
export function provideChoices(instanceId: () => string): void {
	const apps = useApps();
	const asked = new Map<string | undefined, Reactive<Choices>>();
	provide(OFFER, (kind) => {
		const known = asked.get(kind);
		if (known) return known;
		const choices = choicesFrom(
			kind === undefined
				? apps
				: () => lookUp({ instanceId: instanceId(), kind }),
		);
		asked.set(kind, choices);
		return choices;
	});
}

export const useChoices = (): Offer => inject(OFFER)!;
