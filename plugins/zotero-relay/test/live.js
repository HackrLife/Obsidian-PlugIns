// Live checks against Zotero desktop's local API. Run with Zotero open and local access on:
//   npm run build && node test/live.js
// Read-only: it never writes to Zotero or to a vault.
"use strict";
const stub = require("./obsidian-stub");
const relay = require("../build/main.js");
const { moment } = require("./obsidian-stub");

const http = async (url, headers) => {
	const res = await fetch(url, { headers });
	const out = {};
	res.headers.forEach((v, k) => (out[k.toLowerCase()] = v));
	return { status: res.status, headers: out, text: await res.text() };
};

let failures = 0;
const check = (label, ok, detail = "") => {
	if (!ok) failures++;
	console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
};

(async () => {
	const probe = await relay.probeLocal(http);
	check("probe /users/0/items?limit=1 within 750 ms", probe === "ok", probe);
	if (probe !== "ok") process.exit(1);
	const raw = await http(`${relay.LOCAL_BASE}/users/0/items?limit=1`, { "Zotero-API-Version": "3" });
	console.log(`     Zotero ${raw.headers["x-zotero-version"]}, schema ${raw.headers["zotero-schema-version"]}`);

	const { client } = await relay.connect("auto", "", "", false, http);
	check("auto mode picks desktop when local access is on", client.kind === "local");
	const lib = relay.USER_LIBRARY;

	// Pagination: every item with limit 100, again with limit 7, and with no limit at all.
	const total = Number((await client.request(`/users/0/items`, { limit: 1 })).headers["total-results"]);
	const big = await client.getAll(`/users/0/items`, {}, 100);
	const small = await client.getAll(`/users/0/items`, {}, 7);
	check("pagination: limit 100 and limit 7 return every item", big.length === total && small.length === total, `${total} items, ${small.length} via ${Math.ceil(total / 7)} pages`);
	check("pagination: no duplicates across pages", new Set(small.map((i) => i.key)).size === total);
	const unbounded = JSON.parse((await http(`${relay.LOCAL_BASE}/users/0/items`, {})).text);
	check("reported: local API has no default page limit", unbounded.length === total, `unbounded query returned ${unbounded.length} of ${total}`);

	// Search
	const hits = await client.search(lib, "AI");
	check("search: titleCreatorYear with limit 50", hits.length > 0 && hits.length <= 50, `${hits.length} hits`);
	check("search: only regular items", hits.every((h) => !["attachment", "note", "annotation"].includes(h.data.itemType)));
	const recent = await client.search(lib, "");
	check("search: empty query lists recent items", recent.length > 0);
	const everything = await client.searchEverything(lib, "economic");
	check("search: qmode=everything works locally", Array.isArray(everything), `${everything.length} hits`);

	// Reported endpoint differences
	for (const [label, path, expect] of [
		["reported: /keys/ is missing locally", "/keys/current", (s) => s >= 400],
		["reported: /items/<key>/tags is missing locally", `/users/0/items/${hits[0].key}/tags`, (s) => s >= 400],
	]) {
		const r = await http(`${relay.LOCAL_BASE}${path}`, { "Zotero-API-Version": "3" });
		check(label, expect(r.status), `HTTP ${r.status}`);
	}
	const groups = await client.groups();
	check("groups endpoint answers locally", Array.isArray(groups), `${groups.length} group libraries`);
	const collections = await client.collections(lib);
	check("collections", collections.size >= 0, `${collections.size} collections`);

	// include=bib,citation locally
	const withBib = await client.getJson(`/users/0/items/${hits[0].key}`, { include: "data,bib,citation", style: "apa", locale: "en-US" });
	const itemKeyed = await client.items(lib, [hits[0].key, hits[1].key]);
	check("itemKey lookups return only the requested items", itemKeyed.length === 2 && itemKeyed.every((i) => i.key === hits[0].key || i.key === hits[1].key));
	check("reported: local include=bib,citation works", typeof withBib.bib === "string" && withBib.bib.includes("csl-entry") && typeof withBib.citation === "string", (withBib.citation || "").replace(/<[^>]+>/g, ""));

	// Every regular item renders through the default template and composes into a note.
	const tops = big.filter((i) => !i.data.parentItem && !["attachment", "note", "annotation"].includes(i.data.itemType));
	const engine = new relay.TemplateEngine({ read: async () => null });
	const tpl = await engine.load(relay.DEFAULT_TEMPLATE_PATH, relay.DEFAULT_TEMPLATE);
	let rendered = 0;
	let withNotes = 0;
	let withPdf = 0;
	let annotations = 0;
	const citekeys = { native: 0, extra: 0, "item-key": 0 };
	const problems = [];
	for (const item of tops) {
		try {
			const bundle = await relay.fetchItemBundle(client, lib, item.key, "apa", "en-US", collections);
			const data = relay.buildTemplateData({ lib, ...bundle, webUserId: "", importDate: moment(), lastImportDate: null, isFirstImport: true, textCleanup: false, htmlToMd: stub.htmlToMarkdown });
			citekeys[data.citekeySource]++;
			if (data.markdownNotes) withNotes++;
			if (data.pdfZoteroLink) withPdf++;
			annotations += data.annotations.length;
			if (!data.bibliography) problems.push(`${item.key}: no bibliography`);
			if (!/^https:\/\/www\.zotero\.org\/users\/\d+\/items\//.test(data.webURI)) problems.push(`${item.key}: webURI ${data.webURI}`);
			const persist = { existing: new Map(), used: new Set() };
			const out = engine.render(tpl, data, persist);
			const note = relay.composeNote(out, null, new Map(), persist.used, relay.identityOf(lib, bundle.item, ""), moment());
			const blocks = relay.parsePersistBlocks(note.content);
			if (blocks.size !== 4) problems.push(`${item.key}: ${blocks.size} persist blocks`);
			if (!relay.parseImportFooter(note.content)) problems.push(`${item.key}: no footer`);
			const path = relay.cleanNotePath(engine.render(relay.TemplateEngine.parse("Literature/{{citekey}} {{ title | truncate(40, true, '') }}.md", "out"), data));
			if (!path.startsWith("Literature/")) problems.push(`${item.key}: path ${path}`);
			rendered++;
		} catch (e) {
			problems.push(`${item.key}: ${relay.errorMessage(e)}`);
		}
	}
	check(`every regular item renders and composes (${tops.length} items)`, rendered === tops.length && !problems.length, problems.slice(0, 5).join("; "));
	console.log(`     citekeys: native ${citekeys.native}, Extra ${citekeys.extra}, item key ${citekeys["item-key"]} · ${withPdf} with a PDF · ${withNotes} with child notes · ${annotations} annotations`);
	check("PDF attachments resolve to local paths", tops.length === 0 || withPdf > 0);

	// Annotations and citekeys, when the library has them
	const annotated = [];
	const extraKeyed = [];
	for (const item of tops) {
		const bundle = await relay.fetchItemBundle(client, lib, item.key, "", "en-US", collections);
		const data = relay.buildTemplateData({ lib, ...bundle, webUserId: "", importDate: moment(), lastImportDate: null, isFirstImport: true, textCleanup: false, htmlToMd: stub.htmlToMarkdown });
		if (data.annotations.length) annotated.push({ item, bundle, data });
		if (data.citekeySource === "extra") extraKeyed.push(data);
	}
	// Annotations on any attachment, including standalone PDFs that can't be imported as items.
	const allAnnotations = await client.getAll(`/users/0/items`, { itemType: "annotation" });
	const byAttachment = new Map();
	for (const a of allAnnotations) byAttachment.set(a.data.parentItem, (byAttachment.get(a.data.parentItem) ?? 0) + 1);
	for (const [att, n] of byAttachment) {
		const plain = await client.children(lib, att);
		const fetched = await client.annotations(lib, att);
		check(`annotations on ${att} are fetched (${n} in the library)`, fetched.length === n, `plain /children returns ${plain.filter((c) => c.data.itemType === "annotation").length}`);
		const parent = big.find((i) => i.key === att)?.data.parentItem;
		if (!parent) console.log(`     ${att} is a standalone PDF with no parent item, so its ${n} annotations can't be imported until it has one`);
	}
	if (!annotated.length) console.log("     (no annotations on importable items: annotation checks skipped)");
	for (const { item, bundle, data } of annotated) {
		const anns = data.annotations;
		const label = `${item.key} (${anns.length} annotations)`;
		const raw = [...bundle.annotations.values()].flat().filter((a) => a.data.itemType === "annotation");
		check(`${label}: every annotation from Zotero is in the data`, raw.length === anns.length, `${raw.length} from Zotero`);
		const sortKeys = anns.map((a) => raw.find((r) => r.key === a.key).data.annotationSortIndex);
		check(`${label}: ordered by page then position`, sortKeys.every((k, i) => i === 0 || sortKeys[i - 1] <= k));
		const colored = anns.filter((a) => a.color);
		check(`${label}: colour categories`, colored.every((a) => a.colorCategory), [...new Set(colored.map((a) => `${a.color}→${a.colorCategory}`))].join(", "));
		check(`${label}: pages and page labels`, anns.every((a) => a.page === null || (a.page >= 1 && a.pageLabel)), [...new Set(anns.map((a) => a.pageLabel))].slice(0, 8).join(" "));
		check(`${label}: desktop URIs open the annotation`, anns.every((a) => /^zotero:\/\/open-pdf\/library\/items\/[A-Z0-9]{8}\?(page=\d+&)?annotation=[A-Z0-9]{8}$/.test(a.desktopURI)));
		check(`${label}: dates are moments`, anns.every((a) => moment.isMoment(a.date) && a.date.isValid()));
		console.log(`     types: ${[...new Set(anns.map((a) => a.type))].join(", ")}; first: “${(anns[0].annotatedText || anns[0].comment).slice(0, 60)}”`);
		const halfway = anns.map((a) => a.date.valueOf()).sort((a, b) => a - b)[Math.floor(anns.length / 2)];
		const after = await engine.renderString('{{ annotations | filterby("date", "dateafter", since) | length }}', { annotations: anns, since: moment(halfway) });
		check(`${label}: filterby dateafter`, Number(after) === anns.filter((a) => a.date.valueOf() > halfway).length, `${after} after the median date`);
		// Re-import twice with personal text: no duplicates, text kept.
		const persist1 = { existing: new Map(), used: new Set() };
		const v1 = relay.composeNote(engine.render(tpl, data, persist1), null, new Map(), persist1.used, relay.identityOf(lib, bundle.item, ""), moment()).content;
		const edited = v1.replace("%% begin findings %%\n\n%% end findings %%", "%% begin findings %%\nMy finding.\n%% end findings %%");
		const blocks = relay.parsePersistBlocks(edited);
		const persist2 = { existing: blocks, used: new Set() };
		const v2 = relay.composeNote(engine.render(tpl, { ...data, isFirstImport: false }, persist2), edited, blocks, persist2.used, relay.identityOf(lib, bundle.item, ""), moment()).content;
		const dupes = anns.filter((a) => (v2.split(`annotation=${a.key})`).length - 1) !== 1);
		check(`${label}: re-import keeps personal text, each annotation once`, /My finding\./.test(v2) && !dupes.length, dupes.length ? `${dupes.length} duplicated or missing` : "");
	}
	if (!extraKeyed.length) console.log("     (no Citation Key lines in Extra: Extra citekey check skipped)");
	for (const d of extraKeyed) check(`citekey from Extra: ${d.key} → ${d.citekey}`, d.citekey && d.citekey !== d.key && relay.cleanNotePath(`Literature/${d.citekey}.md`) === `Literature/${d.citekey}.md`);

	// Formatting styles
	const keys = tops.slice(0, 5).map((i) => i.key);
	for (const style of ["apa", "chicago-author-date", "ieee"]) {
		const [bib] = await client.formatted(lib, keys, "bib", style, "en-US");
		const cites = await client.formatted(lib, keys, "citation", style, "en-US");
		const entries = (bib.match(/csl-entry/g) || []).length;
		check(`bibliography and citations in ${style}`, entries === keys.length && cites.every(Boolean), `${entries} entries; first citation ${stub.htmlToMarkdown(cites[0])}`);
	}
	try {
		await client.formatted(lib, keys.slice(0, 1), "bib", "no-such-style-xyz", "en-US");
		check("a missing style is reported", false, "Zotero accepted it");
	} catch (e) {
		check("a missing style is reported", e instanceof relay.ZoteroError, `${e.kind}: ${e.message.slice(0, 120)}`);
	}

	// Local-vs-web parity: empty fields
	const sparse = tops.find((i) => !("publicationTitle" in i.data));
	if (sparse) {
		const bundle = await relay.fetchItemBundle(client, lib, sparse.key, "", "en-US", collections);
		const data = relay.buildTemplateData({ lib, ...bundle, webUserId: "", importDate: moment(), lastImportDate: null, isFirstImport: true, textCleanup: false, htmlToMd: stub.htmlToMarkdown });
		check("empty fields missing locally are filled with \"\"", data.publicationTitle === "" && data.volume === "");
	}

	// Attachment file endpoint (annotation images aren't available this way)
	const pdf = big.find((i) => i.data.itemType === "attachment" && i.data.contentType === "application/pdf");
	if (pdf) {
		const r = await fetch(`${relay.LOCAL_BASE}/users/0/items/${pdf.key}/file`, { redirect: "manual" });
		console.log(`     /items/<pdf>/file → HTTP ${r.status}${r.headers.get("location") ? ` to ${r.headers.get("location").slice(0, 30)}…` : ""}`);
	}

	console.log(failures ? `\n${failures} check(s) failed` : "\nAll live checks passed");
	process.exit(failures ? 1 : 0);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
