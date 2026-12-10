/** Names of app types, for the pages that list apps. */
import { useI18n } from "vue-i18n";

export interface NamedType {
	type: string;
	name?: string;
	/** The plugin instance that declared a web widget type. */
	instanceId?: string;
}

/**
 * A type's name, with its plugin instance when another type has the same name (two people's
 * YouTube, for example), so they can be told apart.
 */
export function useTypeName(
	types: () => readonly NamedType[],
): (type: string) => string {
	const { t, te } = useI18n();
	const baseName = (x: NamedType | undefined, type: string) =>
		x?.name ?? (te(`apps.types.${type}`) ? t(`apps.types.${type}`) : type);
	return (type) => {
		const x = types().find((o) => o.type === type);
		const name = baseName(x, type);
		if (!x?.instanceId) return name;
		const same = types().some(
			(o) => o.type !== type && baseName(o, o.type) === name,
		);
		return same
			? t("apps.typeInstance", { name, instance: x.instanceId })
			: name;
	};
}
