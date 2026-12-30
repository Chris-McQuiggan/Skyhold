/**
 * The widget and layout commands (design 4.1, 4.2, ADR-024): what each takes, which channels
 * may call it, and the widget service method that runs it.
 */
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { JsonSchema } from "../schema";
import { AMBIENT_TEMPLATE_ID } from "../layout/templates";
import { OPENABLE_ZONES, ZONES } from "../layout/types";
import type { CanvasSize } from "../layout/zones";
import {
	MAX_SLOTS_PER_BAND,
	type InsertArgs,
	type OpenArgs,
	type OpenResult,
} from "./model";
import type { WidgetService } from "./service";

const objectArgs = (
	properties: Record<string, JsonSchema>,
	required: string[] = [],
): JsonSchema => ({
	type: "object",
	additionalProperties: false,
	required,
	properties,
});
const widgetIdArg = { type: "string", minLength: 1, maxLength: 128 } as const;
/** By voice: the apps that a name or a kind of thing may mean, by their configured widget ids. */
const amongArg: JsonSchema = {
	type: "array",
	minItems: 1,
	maxItems: 50,
	items: { type: "string", minLength: 1, maxLength: 64 },
};

export function registerWidgetCommands(
	registry: CommandRegistry,
	widgets: WidgetService,
): void {
	const zoneEnum = { type: "string", enum: [...OPENABLE_ZONES] } as const;
	registry.register<OpenArgs, OpenResult>({
		commandId: "widget.open",
		exposure: ["ui", "mqtt", "voice"],
		args: objectArgs({
			type: { type: "string", minLength: 1, maxLength: 64 },
			configured: { type: "string", minLength: 1, maxLength: 64 },
			among: amongArg,
			target: objectArgs({
				targetId: { type: "string", minLength: 1, maxLength: 128 },
				zone: zoneEnum,
				bandId: { type: "string", minLength: 1, maxLength: 64 },
			}),
			fresh: { type: "boolean" },
			recipe: { type: "string", minLength: 1, maxLength: 300 },
			meal: { type: "string", minLength: 1, maxLength: 40 },
			search: { type: "string", minLength: 1, maxLength: 200 },
			play: { const: true },
			list: { type: "string", minLength: 1, maxLength: 300 },
		}),
		handler: (args, ctx) => {
			// MQTT keeps what it was approved for (design 4.1): a recipe or a meal.
			if (ctx.channel === "mqtt" && (args.search ?? args.list) !== undefined)
				throw new CommandError(
					"invalid-args",
					"A search or a list opens from the hub or by voice only",
				);
			if (ctx.channel !== "voice" && (args.among ?? args.play) !== undefined)
				throw new CommandError(
					"invalid-args",
					"Only a request by voice leaves open which app it is for, or asks for what is found to play",
				);
			return widgets.openWithArgs(args, ctx);
		},
	});
	registry.register<
		{ widgetId?: string; configured?: string; among?: string[] },
		{ configured: string } | void
	>({
		commandId: "widget.close",
		exposure: ["ui", "mqtt", "voice"],
		args: objectArgs({
			widgetId: widgetIdArg,
			// By voice: the app someone named, or the one last touched or opened, of these or of all.
			configured: { type: "string", minLength: 1, maxLength: 64 },
			among: amongArg,
		}),
		handler: ({ widgetId, configured, among }, ctx) => {
			const named = configured === undefined ? among : [configured];
			if (widgetId !== undefined && named === undefined)
				return widgets.close(widgetId, ctx);
			if (widgetId !== undefined || ctx.channel !== "voice")
				throw new CommandError("invalid-args", "Say which widget to close");
			return { configured: widgets.closeApp(named, ctx) };
		},
	});
	registry.register<{ widgetId: string }, void>({
		commandId: "widget.minimise",
		// Not in the v1 exposure table, so UI-only.
		exposure: ["ui"],
		args: objectArgs({ widgetId: widgetIdArg }, ["widgetId"]),
		handler: ({ widgetId }, ctx) => widgets.minimise(widgetId, ctx),
	});
	registry.register<{ widgetId: string }, void>({
		commandId: "widget.reset",
		// Start over. Not in the v1 exposure table, so UI-only.
		exposure: ["ui"],
		args: objectArgs({ widgetId: widgetIdArg }, ["widgetId"]),
		handler: ({ widgetId }) => widgets.reset(widgetId),
	});
	registry.register<{ widgetId: string }, void>({
		commandId: "widget.focus",
		exposure: ["ui", "mqtt"],
		args: objectArgs({ widgetId: widgetIdArg }, ["widgetId"]),
		handler: ({ widgetId }, ctx) => widgets.focus(widgetId, ctx.source),
	});
	registry.register<
		{ widgetId: string; expanded?: boolean },
		{ expanded: boolean }
	>({
		commandId: "widget.fullscreen",
		exposure: ["ui", "mqtt"],
		args: objectArgs({ widgetId: widgetIdArg, expanded: { type: "boolean" } }, [
			"widgetId",
		]),
		handler: ({ widgetId, expanded }) => widgets.expand(widgetId, expanded),
	});
	registry.register<{ widgetId: string; bandId: string; slotId: string }, void>(
		{
			commandId: "widget.move",
			exposure: ["ui"],
			args: objectArgs(
				{
					widgetId: widgetIdArg,
					bandId: { type: "string" },
					slotId: { type: "string" },
				},
				["widgetId", "bandId", "slotId"],
			),
			handler: (args) => widgets.move(args.widgetId, args.bandId, args.slotId),
		},
	);
	registry.register<{ bandId: string; slotId?: string; weight: number }, void>({
		commandId: "widget.resize",
		exposure: ["ui"],
		args: objectArgs(
			{
				bandId: { type: "string" },
				slotId: { type: "string" },
				weight: { type: "number", minimum: 0.25, maximum: 8 },
			},
			["bandId", "weight"],
		),
		handler: (args) => widgets.resize(args.bandId, args.slotId, args.weight),
	});
	registry.register<{ widgetId: string; holds: boolean }, void>({
		commandId: "widget.hold",
		exposure: ["ui"],
		args: objectArgs({ widgetId: widgetIdArg, holds: { type: "boolean" } }, [
			"widgetId",
			"holds",
		]),
		handler: ({ widgetId, holds }) => widgets.hold(widgetId, holds),
	});
	registry.register<{ widgetId: string; snapshot: unknown }, void>({
		commandId: "widget.snapshot",
		exposure: ["ui"],
		args: objectArgs({ widgetId: widgetIdArg, snapshot: {} }, [
			"widgetId",
			"snapshot",
		]),
		handler: ({ widgetId, snapshot }) =>
			widgets.setSnapshot(widgetId, snapshot),
	});
	registry.register<{ layoutId: string }, void>({
		commandId: "layout.apply",
		exposure: ["ui", "mqtt", "voice"],
		args: objectArgs(
			{ layoutId: { type: "string", minLength: 1, maxLength: 64 } },
			["layoutId"],
		),
		handler: ({ layoutId }, ctx) => {
			if (ctx.channel === "voice" && layoutId !== AMBIENT_TEMPLATE_ID)
				throw new CommandError(
					"not-allowed",
					"By voice, only the main screen can be shown",
				);
			widgets.apply(layoutId, ctx);
		},
	});
	registry.register<Record<string, never>, void>({
		commandId: "layout.resume",
		// The dock's Resume chip. Not in the v1 table, so UI-only.
		exposure: ["ui"],
		args: objectArgs({}),
		handler: () => widgets.resume(),
	});
	// The renderer reports its window's shape; the canvas follows it (design 7.1). UI-only.
	registry.register<CanvasSize, CanvasSize>({
		commandId: "layout.viewport",
		exposure: ["ui"],
		args: objectArgs(
			{
				widthPx: { type: "integer", minimum: 1, maximum: 100_000 },
				heightPx: { type: "integer", minimum: 1, maximum: 100_000 },
			},
			["widthPx", "heightPx"],
		),
		handler: (viewport) => widgets.setViewport(viewport),
	});
	registry.register<{ active: boolean }, { active: boolean }>({
		commandId: "layout.edit",
		exposure: ["ui"],
		args: objectArgs({ active: { type: "boolean" } }, ["active"]),
		handler: ({ active }) => widgets.setEditing(active),
	});

	// Editing commands (ADR-024). Not in the v1 exposure table, so UI-only; edit mode only.
	const idArg = { type: "string", minLength: 1, maxLength: 64 } as const;
	const zoneArg = { type: "string", enum: [...ZONES] } as const;
	registry.register<
		InsertArgs,
		{ bandId: string; slotId: string; widgetId: string | null }
	>({
		commandId: "layout.insert",
		exposure: ["ui"],
		args: objectArgs(
			{
				type: idArg,
				from: objectArgs({ bandId: idArg, slotId: idArg }, [
					"bandId",
					"slotId",
				]),
				into: objectArgs(
					{
						bandId: idArg,
						index: {
							type: "integer",
							minimum: 0,
							maximum: MAX_SLOTS_PER_BAND,
						},
					},
					["bandId", "index"],
				),
				newBand: objectArgs({ zone: zoneArg, beforeBandId: idArg }, ["zone"]),
			},
			[],
		),
		handler: (args) => widgets.insertElement(args),
	});
	registry.register<{ bandId: string; slotId: string }, void>({
		commandId: "layout.remove",
		exposure: ["ui"],
		args: objectArgs({ bandId: idArg, slotId: idArg }, ["bandId", "slotId"]),
		handler: (args) => widgets.removeElement(args.bandId, args.slotId),
	});
	registry.register<{ bandId: string }, void>({
		commandId: "layout.remove-band",
		exposure: ["ui"],
		args: objectArgs({ bandId: idArg }, ["bandId"]),
		handler: ({ bandId }) => widgets.removeBand(bandId),
	});
	registry.register<
		{
			bandId: string;
			slotId: string;
			scroll?: boolean;
			options?: Record<string, unknown>;
		},
		void
	>({
		commandId: "layout.configure",
		exposure: ["ui"],
		args: objectArgs(
			{
				bandId: idArg,
				slotId: idArg,
				scroll: { type: "boolean" },
				// Checked against the element type's declared options (ADR-025).
				options: { type: "object" },
			},
			["bandId", "slotId"],
		),
		handler: (args) =>
			widgets.configureElement(args.bandId, args.slotId, {
				scroll: args.scroll,
				options: args.options,
			}),
	});
	registry.register<{ zone: "stretch" | "adult"; bottomPx: number }, void>({
		commandId: "layout.split",
		exposure: ["ui"],
		args: objectArgs(
			{
				zone: { type: "string", enum: ["stretch", "adult"] },
				bottomPx: { type: "integer", minimum: 0, maximum: 4096 },
			},
			["zone", "bottomPx"],
		),
		handler: (args) => widgets.split(args.zone, args.bottomPx),
	});
	registry.register<Record<string, never>, void>({
		commandId: "layout.reset",
		exposure: ["ui"],
		args: objectArgs({}),
		handler: () => widgets.resetLayout(),
	});
	registry.register<Record<string, never>, void>({
		commandId: "layout.undo",
		exposure: ["ui"],
		args: objectArgs({}),
		handler: () => widgets.undo(),
	});
	const pxArg = { type: "integer", minimum: 0, maximum: 4096 } as const;
	registry.register<
		{ stretchBottomPx: number; adultBottomPx: number },
		{ changed: number }
	>({
		// From Settings › Reach zones: turn on scrolling where custom zones need it.
		commandId: "layout.fit-zones",
		exposure: ["ui"],
		args: objectArgs({ stretchBottomPx: pxArg, adultBottomPx: pxArg }, [
			"stretchBottomPx",
			"adultBottomPx",
		]),
		handler: (args) => widgets.fitZones(args),
	});
}
