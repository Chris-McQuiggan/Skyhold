/**
 * One list's items as the Lists app and the glance show them, and ticking or removing them
 * (ADR-023). A change shows as pending until the provider's next update confirms or contradicts
 * it.
 */
import { sortListItems, type ListItem } from "@skyhold/sdk";
import { computed, ref, watch, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useToast } from "../../toast";
import type { ShownList } from "./useLists";

export type ListChange = "check" | "uncheck" | "remove";

export interface ListRow {
	item: ListItem;
	checked: boolean;
	pending: boolean;
}
export interface ListSection {
	id: string;
	title: string | null;
	rows: ListRow[];
}

export function useListItems(shown: Readonly<Ref<ShownList | undefined>>) {
	const { t } = useI18n();
	const invoke = useInvoke();
	const toast = useToast();

	/** Changes sent but not yet confirmed by the provider, by item id. */
	const pending = ref(new Map<string, ListChange>());
	watch(
		() => shown.value?.list,
		() => (pending.value = new Map()),
	);

	const editable = computed(
		() => !!shown.value && !shown.value.stale && !shown.value.list.readOnly,
	);

	const sections = computed<{ open: ListSection[]; done: ListRow[] }>(() => {
		const list = shown.value?.list;
		if (!list) return { open: [], done: [] };
		const groups = new Map((list.groups ?? []).map((g) => [g.id, g.name]));
		const open: ListSection[] = [];
		const done: ListRow[] = [];
		for (const item of sortListItems(list)) {
			const pendingChange = pending.value.get(item.id);
			if (pendingChange === "remove") continue;
			const checked =
				pendingChange === "check"
					? true
					: pendingChange === "uncheck"
						? false
						: item.checked;
			const row = { item, checked, pending: !!pendingChange };
			if (item.checked) {
				done.push(row);
				continue;
			}
			const id = item.group ?? "";
			let section = open.at(-1);
			if (!section || section.id !== id) {
				section = {
					id,
					title: item.group ? (groups.get(item.group) ?? null) : null,
					rows: [],
				};
				open.push(section);
			}
			section.rows.push(row);
		}
		// Ungrouped items get a heading only when the list has groups.
		for (const s of open)
			if (s.id === "" && open.length > 1) s.title = t("widgets.list.other");
		return { open, done };
	});

	const openCount = computed(() =>
		sections.value.open.reduce((n, s) => n + s.rows.length, 0),
	);

	async function change(row: ListRow, action: ListChange): Promise<void> {
		const list = shown.value?.list;
		if (!list || !editable.value) return;
		pending.value = new Map(pending.value).set(row.item.id, action);
		const result = await invoke(`lists.${action}`, {
			list: list.id,
			item: row.item.id,
		});
		if (result.status !== "ok") {
			const next = new Map(pending.value);
			next.delete(row.item.id);
			pending.value = next;
			toast(t("widgets.list.failed"), "lists.result");
		}
	}

	return { sections, openCount, editable, change };
}
