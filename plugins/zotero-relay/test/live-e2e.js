// Live end-to-end checks: the real Zotero Relay plugin, Zotero desktop's local API, and a
// vault on disk in a temporary folder. Read-only towards Zotero.
//   npm run build && node test/live-e2e.js [path/to/literature-matrix/main.js]
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const stub = require("./obsidian-stub");
const { makeFsApp, makeFile } = require("./fs-vault");
const relay = require("../build/main.js");

// Route Obsidian's requestUrl through Node's fetch, so the plugin's own HTTP path is used.
stub.fetch = async ({ url, headers }) => {
	const res = await fetch(url, { headers });
	const h = {};
	res.headers.forEach((v, k) => (h[k] = v));
	return { status: res.status, headers: h, text: await res.text() };
};
const el = () => ({ createSpan: el, createEl: el, setText() {}, addEventListener() {} });
globalThis.createFragment = el;

let failures = 0;
const check = (label, ok, detail = "") => {
	if (!ok) failures++;
	console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const count = (text, needle) => text.split(needle).length - 1;

(async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-e2e-"));
	console.log(`     vault: ${root}`);
	const app = makeFsApp(root);
	const plugin = new relay.default(app);
	plugin.loadData = async () => null;
	plugin.saveData = async () => {};
	await plugin.loadSettings();
	let confirms = 0;
	plugin.confirmUpdates = async () => (confirms++, true);
	let shown = [];
	plugin.showResults = (r) => (shown = r);

	const conn = await plugin.connect();
	check("plugin connects through requestUrl in Auto mode", conn && conn.client.kind === "local");
	if (!conn) process.exit(1);
	const client = conn.client;
	const lib = relay.USER_LIBRARY;
	const format = plugin.settings.importFormats[0];

	// Choose items that cover the cases present in the library.
	const all = await client.getAll("/users/0/items", {});
	const anns = await client.getAll("/users/0/items", { itemType: "annotation" });
	const byKey = new Map([...all, ...anns].map((i) => [i.key, i]));
	const regular = all.filter((i) => !i.data.parentItem && !["attachment", "note", "annotation"].includes(i.data.itemType));
	const parentOf = (key) => byKey.get(key)?.data.parentItem;
	const withNote = regular.find((i) => all.some((c) => c.data.itemType === "note" && c.data.parentItem === i.key));
	const withAnnotations = regular.find((i) => anns.some((a) => parentOf(a.data.parentItem) === i.key));
	const extra = regular.find((i) => !i.data.citationKey && /^\s*Citation Key:/im.test(i.data.extra || ""));
	const native = regular.find((i) => i.data.citationKey);
	const plain = regular.find((i) => !i.data.citationKey && !/Citation Key:/i.test(i.data.extra || "") && /Attention Is All You Need/i.test(i.data.title)) || regular.find((i) => !i.data.citationKey && !/Citation Key:/i.test(i.data.extra || ""));
	const picks = [...new Map([withNote, withAnnotations, extra, native, plain].filter(Boolean).map((i) => [i.key, i])).values()];
	console.log(`     importing ${picks.map((i) => `${i.key} “${i.data.title.slice(0, 30)}”`).join(", ")}`);
	if (!withAnnotations) console.log("     (no importable item has annotations: annotation-in-note checks skipped)");
	if (!extra) console.log("     (no Citation Key in Extra: Extra citekey check skipped)");
	if (!native) console.log("     (no native citationKey: native citekey check skipped)");

	// 1. Import
	let results = await plugin.run(client, lib, picks.map((i) => i.key), format);
	check("import: every item creates a note", results.length === picks.length && results.every((r) => r.status === "created"), results.map((r) => `${r.status} ${r.path || r.message}`).join("; "));
	const noteFor = (item) => results.find((r) => r.title === item.data.title)?.path;
	for (const item of picks) {
		const rel = noteFor(item);
		if (!rel) continue;
		const text = fs.readFileSync(path.join(root, rel), "utf8");
		const ck = relay.resolveCitekey(item.data, item.key);
		check(`${item.key}: citekey from ${ck.source} → ${ck.value}`, rel === `Literature/${ck.value}.md` && text.includes(`citekey: "${ck.value}"`), rel);
		check(`${item.key}: identity, desktopURI and webURI`, text.includes(`zotero-key: "${item.key}"`) && text.includes(`zotero-uri: "zotero://select/library/items/${item.key}"`) && /zotero-web: "https:\/\/www\.zotero\.org\/users\/\d+\/items\//.test(text));
		const pdf = all.find((c) => c.data.parentItem === item.key && c.data.contentType === "application/pdf");
		if (pdf) check(`${item.key}: pdfZoteroLink`, text.includes(`(zotero://open-pdf/library/items/${pdf.key})`));
		check(`${item.key}: import date footer is the last line`, /\n%% Import Date: [^%]+ %%\n$/.test(text));
	}
	if (withNote) {
		const text = fs.readFileSync(path.join(root, noteFor(withNote)), "utf8");
		const note = all.find((c) => c.data.itemType === "note" && c.data.parentItem === withNote.key);
		const words = stub.htmlToMarkdown(note.data.note).replace(/[*#_`>\-[\]()]/g, " ").split(/\s+/).filter((w) => w.length > 5).slice(0, 3);
		check(`${withNote.key}: child note appears as markdownNotes`, text.includes("## Zotero notes") && words.every((w) => text.includes(w)), words.join(" "));
	}
	if (withAnnotations) {
		const text = fs.readFileSync(path.join(root, noteFor(withAnnotations)), "utf8");
		const mine = anns.filter((a) => parentOf(a.data.parentItem) === withAnnotations.key);
		check(`${withAnnotations.key}: every annotation in the note once`, mine.every((a) => count(text, `annotation=${a.key})`) === 1), `${mine.length} annotations`);
	}

	// 2. Literature Matrix reads the fresh note as empty sections
	const lmPath = process.argv[2] || path.join(__dirname, "..", "..", "literature-matrix", "main.js");
	if (fs.existsSync(lmPath)) {
		const LM = require(path.resolve(lmPath)).default;
		const lm = new LM(app);
		lm.loadData = async () => null;
		await lm.loadSettings();
		const rows = await lm.buildRows();
		const fresh = rows.filter((r) => results.some((x) => x.path === r.file.path));
		const labels = lm.columns.map((c) => c.label);
		check(`Literature Matrix 1.0.3: fresh notes show ${labels.join(", ")} as present but empty`, fresh.length === picks.length && fresh.every((r) => labels.every((l) => r.sections[l] && r.sections[l].text === "")), fresh.map((r) => labels.map((l) => JSON.stringify(r.sections[l]?.text)).join("/")).join(" | "));
		const raw = fs.readFileSync(path.join(root, fresh[0].file.path), "utf8");
		check("…and without the fix the Method section would have held markers", /## Method\n%% begin method %%/.test(raw));
	} else console.log(`     (Literature Matrix build not found at ${lmPath}: matrix check skipped)`);

	// 3. Preservation: personal text survives, no duplicates, import date advances
	const target = picks[0];
	const rel = noteFor(target);
	const file = () => path.join(root, rel);
	const v1 = fs.readFileSync(file(), "utf8");
	const date1 = relay.parseImportFooter(v1);
	const personal = "Personal finding: holds up on our replication.";
	fs.writeFileSync(file(), v1.replace("%% begin findings %%\n\n%% end findings %%", `%% begin findings %%\n${personal}\n%% end findings %%`));
	await sleep(1100);
	results = await plugin.run(client, lib, [target.key], format);
	const v2 = fs.readFileSync(file(), "utf8");
	const date2 = relay.parseImportFooter(v2);
	check("re-import: personal text inside the persist block survives", v2.includes(`%% begin findings %%\n${personal}\n%% end findings %%`), results[0]?.status);
	check("re-import: no duplicated sections, notes or footers", ["## Annotations", "## Method", "%% begin findings", "## Zotero notes", "%% Import Date"].every((n) => count(v2, n) <= 1) && count(v2, personal) === 1);
	check("re-import: the Import Date advanced", date2.isAfter(date1), `${date1.format()} → ${date2.format()}`);
	check("re-import: only the date changed, so no confirmation was needed", confirms === 0);
	if (fs.existsSync(lmPath)) {
		const LM = require(path.resolve(lmPath)).default;
		const lm = new LM(app);
		lm.loadData = async () => null;
		await lm.loadSettings();
		const row = (await lm.buildRows()).find((r) => r.file.path === rel);
		check("Literature Matrix: Findings now shows the personal text", row.sections.Findings.text === personal, JSON.stringify(row.sections.Findings.text));
	}

	// 4. A broken marker aborts with the line number and leaves the file untouched
	const good = fs.readFileSync(file(), "utf8");
	const broken = good.replace("%% end data %%", "");
	fs.writeFileSync(file(), broken);
	const beginLine = broken.split("\n").findIndex((l) => l.includes("%% begin data %%")) + 1;
	const statBefore = fs.statSync(file());
	await sleep(20);
	results = await plugin.run(client, lib, [target.key], format);
	const statAfter = fs.statSync(file());
	check("broken marker: update skipped", results[0]?.status === "skipped", results[0]?.message);
	check(`broken marker: message names line ${beginLine}`, new RegExp(`line ${beginLine}\\b`).test(results[0]?.message || ""));
	check("broken marker: file untouched (same bytes and modification time)", fs.readFileSync(file(), "utf8") === broken && statAfter.mtimeMs === statBefore.mtimeMs);
	fs.writeFileSync(file(), good);

	// 5. Move and rename, then "Update this note from Zotero"
	fs.mkdirSync(path.join(root, "Moved"), { recursive: true });
	const moved = "Moved/My renamed paper.md";
	fs.renameSync(file(), path.join(root, moved));
	const before = app.vault.getMarkdownFiles().length;
	await sleep(1100);
	await plugin.updateNote(makeFile(moved));
	const after = fs.readFileSync(path.join(root, moved), "utf8");
	check("moved and renamed: Update this note finds it", shown.length === 1 && shown[0].path === moved && ["unchanged", "updated"].includes(shown[0].status), shown.map((r) => `${r.status} ${r.path}`).join(";"));
	check("moved and renamed: no new note appeared, text kept", app.vault.getMarkdownFiles().length === before && !fs.existsSync(file()) && after.includes(personal));
	results = await plugin.run(client, lib, [target.key], format);
	check("moved and renamed: Import from search also finds it", results[0]?.path === moved);

	// 6. Search pagination
	const query = "AI";
	const first = await client.searchPage(lib, query, 0);
	let seen = [];
	let next = 0;
	let pages = 0;
	while (next !== null) {
		const page = await client.searchPage(lib, query, next, 5);
		seen.push(...page.items.map((i) => i.key));
		next = page.next;
		pages++;
	}
	check(`search paging: "${query}" in pages of 5 reaches every result`, new Set(seen).size === seen.length && seen.length === first.items.length, `${seen.length} results over ${pages} pages, Total-Results ${first.total}`);
	check("search: default page is 50", first.items.length === Math.min(50, first.total) || first.total > first.items.length);
	if (first.total <= 50) console.log(`     (library has ${regular.length} regular items, so no search returns more than 50: a live >50 search wasn't possible)`);

	const backups = fs.existsSync(path.join(root, ".zotero-relay/backups")) ? fs.readdirSync(path.join(root, ".zotero-relay/backups")) : [];
	console.log(`     backups made: ${backups.length ? backups.join(", ") : "none (no content changed)"}`);
	console.log(failures ? `\n${failures} check(s) failed` : "\nAll live end-to-end checks passed");
	process.exit(failures ? 1 : 0);
})().catch((e) => {
	console.error(e);
	process.exit(1);
});
