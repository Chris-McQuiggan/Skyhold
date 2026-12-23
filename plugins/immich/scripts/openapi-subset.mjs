#!/usr/bin/env node
/**
 * Writes `test/fixtures/openapi-subset.json`: the paths, query parameters and schema fields the
 * plugin uses, taken from an Immich OpenAPI document (docs/plugins/immich.md#api).
 *
 *   node scripts/openapi-subset.mjs <immich-openapi-specs.json> <tag, e.g. v4.0.1>
 *
 * Download the document for a release tag first, from
 * https://raw.githubusercontent.com/immich-app/immich/<tag>/open-api/immich-openapi-specs.json.
 * The script reads only the file it is given and makes no network requests.
 */
import { readFileSync, writeFileSync } from "node:fs";

const PATHS = {
	"/server/version": "get",
	"/server/features": "get",
	"/users/me": "get",
	"/albums": "get",
	"/albums/{id}": "get",
	"/people": "get",
	"/people/{id}/thumbnail": "get",
	"/faces": "get",
	"/tags": "get",
	"/view/folder/unique-paths": "get",
	"/view/folder": "get",
	"/timeline/buckets": "get",
	"/search/metadata": "post",
	"/search/smart": "post",
	"/search/random": "post",
	"/assets/{id}": "get",
	"/assets/{id}/thumbnail": "get",
	"/assets/{id}/video/playback": "get",
	"/map/markers": "get",
	"/memories": "get",
};

const SCHEMAS = [
	"ServerVersionResponseDto",
	"ServerFeaturesDto",
	"AssetResponseDto",
	"ExifResponseDto",
	"TagResponseDto",
	"AlbumResponseDto",
	"PeopleResponseDto",
	"PersonResponseDto",
	"MetadataSearchDto",
	"SmartSearchDto",
	"RandomSearchDto",
	"SearchFilter",
	"IdsFilter",
	"SearchOrder",
	"SearchOrderField",
	"SearchResponseDto",
	"SearchAssetResponseDto",
	"MapMarkerResponseDto",
	"MemoryResponseDto",
	"AssetFaceResponseDto",
	"TimeBucketsResponseDto",
	"AssetVisibility",
	"AssetTypeEnum",
	"AssetMediaSize",
];

const [specPath, tag] = process.argv.slice(2);
if (!specPath || !tag) {
	console.error("usage: openapi-subset.mjs <immich-openapi-specs.json> <tag>");
	process.exit(2);
}
const spec = JSON.parse(readFileSync(specPath, "utf8"));
const sorted = (xs) => [...xs].sort();

const paths = {};
for (const [path, method] of Object.entries(PATHS)) {
	const op = spec.paths[path]?.[method];
	if (!op) throw new Error(`${method.toUpperCase()} ${path} is not in ${tag}`);
	paths[path] = {
		method,
		query: sorted(
			(op.parameters ?? []).filter((p) => p.in === "query").map((p) => p.name),
		),
	};
}

const schemas = {};
for (const name of SCHEMAS) {
	const s = spec.components.schemas[name];
	if (!s) throw new Error(`Schema ${name} is not in ${tag}`);
	if (s.enum) {
		schemas[name] = { enum: sorted(s.enum) };
		continue;
	}
	const props = Object.entries(s.properties ?? {});
	schemas[name] = {
		required: sorted(s.required ?? []),
		properties: sorted(props.map(([k]) => k)),
		deprecated: sorted(props.filter(([, v]) => v.deprecated).map(([k]) => k)),
	};
}

const out = new URL("../test/fixtures/openapi-subset.json", import.meta.url);
const subset = {
	source: `https://github.com/immich-app/immich/blob/${tag}/open-api/immich-openapi-specs.json`,
	version: spec.info.version,
	openapi: spec.openapi,
	retrieved: new Date().toISOString().slice(0, 10),
	paths,
	schemas,
};
writeFileSync(out, `${JSON.stringify(subset, null, "\t")}\n`);
console.log(`Wrote ${out.pathname} from Immich ${spec.info.version}`);
