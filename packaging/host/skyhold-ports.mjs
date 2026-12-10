// Prints the ports the firewall guards, from config.jsonc: "admin <port>", "dlna <port>" and
// "subnet <cidr>" lines. Run as the kiosk user; the caller checks every value again. A file that
// cannot be read gives nothing, and the defaults apply.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** JSONC to JSON: comments and trailing commas outside strings. */
function strip(text) {
	let out = "";
	for (let i = 0; i < text.length;) {
		const two = text.slice(i, i + 2);
		if (text[i] === '"') {
			const start = i++;
			while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
			out += text.slice(start, ++i);
		} else if (two === "//") {
			while (i < text.length && text[i] !== "\n") i++;
		} else if (two === "/*") {
			const end = text.indexOf("*/", i + 2);
			i = end < 0 ? text.length : end + 2;
		} else out += text[i++];
	}
	return out.replace(
		/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g,
		(_, s, end) => s ?? end,
	);
}

for (const name of ["config.jsonc"]) {
	let config;
	try {
		config = JSON.parse(
			strip(readFileSync(join(process.argv[2], name), "utf8")),
		);
	} catch {
		continue;
	}
	if (Number.isInteger(config?.admin?.port))
		console.log(`admin ${config.admin.port}`);
	for (const p of Array.isArray(config?.plugins) ? config.plugins : []) {
		if (p?.plugin !== "dlna" || p.enabled === false) continue;
		if (Number.isInteger(p.settings?.port))
			console.log(`dlna ${p.settings.port}`);
		const subnets = p.settings?.senderSubnets;
		for (const s of Array.isArray(subnets) ? subnets.slice(0, 32) : [])
			if (typeof s === "string" && !/\s/.test(s)) console.log(`subnet ${s}`);
	}
	break;
}
