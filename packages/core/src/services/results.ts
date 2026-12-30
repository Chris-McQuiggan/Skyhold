/**
 * What is on the screen to choose from, such as the recipes that a search found (ADR-047): an app says
 * what it lists, in the order it does, and someone can open "the second one" by voice. The list is
 * gone with the app or once it shows something else, and is never kept.
 */
import type { VoiceNamed } from "@skyhold/sdk";
import {
	CommandError,
	type CallContext,
	type CommandRegistry,
} from "../commands/registry";
import type { JsonSchema } from "../schema";
import type { StateTree } from "../state";
import type { OpenResult, TypeArg } from "../widgets/model";
import type { WidgetService } from "../widgets/service";

/** The types of app that list things, with the argument of `widget.open` that opens one of them. */
const OPENS: Record<string, TypeArg> = { recipes: "recipe" };

/** The most that an app can list; a voice assistant takes no more. */
export const MAX_RESULTS = 200;

const idArg: JsonSchema = { type: "string", minLength: 1, maxLength: 300 };

export class ResultsService {
	private readonly listed = new Map<string, VoiceNamed[]>();

	constructor(
		private readonly state: StateTree,
		private readonly widgets: WidgetService,
	) {
		this.publish();
		state.subscribe("widgets.instances", () => this.forget(), {
			immediate: false,
		});
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<{ widgetId: string; results: VoiceNamed[] }, void>({
			commandId: "widget.results",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["widgetId", "results"],
				properties: {
					widgetId: idArg,
					results: {
						type: "array",
						maxItems: MAX_RESULTS,
						items: {
							type: "object",
							additionalProperties: false,
							required: ["id", "name"],
							properties: { id: idArg, name: { ...idArg, maxLength: 500 } },
						},
					},
				},
			},
			handler: ({ widgetId, results }) => {
				// An app that closes says that it lists nothing, by when it is gone already.
				if (!results.length) this.listed.delete(widgetId);
				else if (this.widgets.instance(widgetId)?.status === "open")
					this.listed.set(widgetId, results);
				else throw new CommandError("unknown-widget", "No such widget is open");
				this.publish();
			},
		});
		registry.register<{ item: string }, OpenResult>({
			commandId: "results.open",
			exposure: ["voice"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["item"],
				properties: { item: idArg },
			},
			handler: ({ item }, ctx) => this.open(item, ctx),
		});
	}

	/** What there is to choose from now: in the open app last touched or opened that lists anything. */
	current(): VoiceNamed[] {
		return this.front()?.results ?? [];
	}

	private open(item: string, ctx: CallContext): Promise<OpenResult> {
		const front = this.front();
		if (!front?.results.some((r) => r.id === item))
			throw new CommandError("not-listed", "That is not on the screen");
		return this.widgets.openWithArgs(
			{
				configured: this.widgets.configuredOf(front.app),
				[OPENS[front.app.type]!]: item,
			},
			ctx,
		);
	}

	private front() {
		for (const app of this.widgets.openApps()) {
			const results = OPENS[app.type] && this.listed.get(app.id);
			if (results) return { app, results };
		}
		return undefined;
	}

	/** Forget the lists of apps that are no longer open. */
	private forget(): void {
		const gone = [...this.listed.keys()].filter(
			(id) => this.widgets.instance(id)?.status !== "open",
		);
		for (const id of gone) this.listed.delete(id);
		if (gone.length) this.publish();
	}

	private publish(): void {
		this.state.set("widgets.results", Object.fromEntries(this.listed));
	}
}
