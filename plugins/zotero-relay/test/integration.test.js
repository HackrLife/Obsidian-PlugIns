"use strict";
// Runs the real plugin pipeline (find note → render → confirm → backup → write) against an
// in-memory vault and a fake Zotero local API shaped like Zotero 10's responses.
const stub = require("./obsidian-stub");
const test = require("node:test");
const assert = require("node:assert/strict");
const relay = require("../build/main.js");

/* ---------- Minimal DOM bits used by the progress notice ---------- */
const el = () => ({ createSpan: el, createEl: el, setText() {}, addEventListener() {} });
globalThis.createFragment = el;

/* ---------- In-memory vault ---------- */
function makeFile(path) {
	const f = new stub.TFile();
	f.path = path;
	f.name = path.split("/").pop();
	f.extension = f.name.includes(".") ? f.name.split(".").pop() : "";
	f.basename = f.name.replace(/\.[^.]+$/, "");
	return f;
}

function parseFrontmatter(text) {
	const m = /^---\n([\s\S]*?)\n---/.exec(text);
	if (!m) return undefined;
	const fm = {};
	for (const line of m[1].split("\n")) {
		const kv = /^([^\s:][^:]*):\s*(.*)$/.exec(line);
		if (!kv) continue;
		let v = kv[2];
		try {
			v = JSON.parse(v);
		} catch {
			/* plain scalar */
		}
		fm[kv[1]] = v;
	}
	return fm;
}

function makeApp() {
	const files = new Map();
	const folders = new Set();
	const hidden = new Map();
	const writes = [];
	const vault = {
		configDir: ".obsidian",
		getMarkdownFiles: () => [...files.values()].filter((e) => e.file.extension === "md").map((e) => e.file),
		getFiles: () => [...files.values()].map((e) => e.file),
		getAbstractFileByPath: (p) => files.get(p)?.file ?? (folders.has(p) ? { path: p } : null),
		read: async (f) => files.get(f.path).content,
		cachedRead: async (f) => files.get(f.path).content,
		create: async (p, c) => {
			if (files.has(p)) throw new Error(`File already exists: ${p}`);
			files.set(p, { file: makeFile(p), content: c });
			writes.push(p);
			return files.get(p).file;
		},
		createFolder: async (p) => void folders.add(p),
		process: async (f, fn) => {
			const entry = files.get(f.path);
			const next = fn(entry.content);
			entry.content = next;
			writes.push(f.path);
			return next;
		},
		adapter: {
			exists: async (p) => hidden.has(p) || [...hidden.keys()].some((k) => k.startsWith(p + "/")),
			mkdir: async () => {},
			write: async (p, c) => void hidden.set(p, c),
			read: async (p) => hidden.get(p),
			list: async (p) => ({ files: [...hidden.keys()].filter((k) => k.startsWith(p + "/") && !k.slice(p.length + 1).includes("/")), folders: [] }),
			remove: async (p) => void hidden.delete(p),
		},
	};
	const app = {
		vault,
		metadataCache: { getFileCache: (f) => ({ frontmatter: parseFrontmatter(files.get(f.path)?.content ?? "") }), getFirstLinkpathDest: () => null },
		fileManager: {
			processFrontMatter: async () => {},
			generateMarkdownLink: (f) => `[[${f.basename}]]`,
		},
		workspace: { getActiveFile: () => null, getLeaf: () => ({ openFile: async () => {} }) },
	};
	const put = (p, c) => files.set(p, { file: makeFile(p), content: c });
	const get = (p) => files.get(p)?.content;
	const move = (from, to) => {
		const e = files.get(from);
		files.delete(from);
		files.set(to, { file: makeFile(to), content: e.content });
	};
	return { app, put, get, move, hidden, writes, files };
}

/* ---------- Fake Zotero local API ---------- */
function makeZotero() {
	const items = new Map();
	const children = new Map();
	const addItem = (key, data, kids = []) => {
		items.set(key, { key, version: 1, library: { type: "user", id: 19250754, name: "My Library" }, links: { alternate: { href: `https://www.zotero.org/users/19250754/items/${key}` } }, meta: { creatorSummary: "Doe", parsedDate: "2021-05-01" }, data: { key, itemType: "journalArticle", ...data } });
		children.set(key, kids);
	};
	const annotation = (key, text, page, sort, extra = {}) => ({ key, library: { type: "user", id: 19250754 }, data: { key, itemType: "annotation", annotationType: "highlight", annotationText: text, annotationColor: "#ffd400", annotationPageLabel: String(page), annotationSortIndex: sort, annotationPosition: JSON.stringify({ pageIndex: page - 1 }), dateAdded: "2026-01-01T00:00:00Z", dateModified: "2026-01-01T00:00:00Z", tags: [], ...extra } });
	const pdf = (key) => ({ key, links: { enclosure: { href: `file:///Users/x/Zotero/storage/${key}/paper.pdf` } }, data: { key, itemType: "attachment", contentType: "application/pdf", linkMode: "imported_file", title: "Full Text PDF", filename: "paper.pdf", tags: [] } });
	const http = async (url) => {
		const u = new URL(url);
		const p = u.pathname.replace(/^\/api/, "");
		const send = (body) => ({ status: 200, headers: { "total-results": String(Array.isArray(body) ? body.length : 1) }, text: JSON.stringify(body) });
		if (p === "/users/0/items" && u.searchParams.get("limit") === "1") return send([...items.values()].slice(0, 1));
		if (p === "/users/0/collections") return send([]);
		let m = /^\/users\/0\/items\/([A-Z0-9]{8})\/children$/.exec(p);
		if (m) {
			const start = Number(u.searchParams.get("start") || 0);
			const limit = Number(u.searchParams.get("limit") || 100);
			// Like Zotero's local API: annotations only come back when itemType=annotation is asked for.
			const all = (children.get(m[1]) ?? []).filter((c) => (c.data.itemType === "annotation") === (u.searchParams.get("itemType") === "annotation"));
			return { status: 200, headers: { "total-results": String(all.length) }, text: JSON.stringify(all.slice(start, start + limit)) };
		}
		m = /^\/users\/0\/items\/([A-Z0-9]{8})$/.exec(p);
		if (m) return items.has(m[1]) ? send(items.get(m[1])) : { status: 404, headers: {}, text: "Not found" };
		return { status: 404, headers: {}, text: "Not found" };
	};
	return { items, children, addItem, annotation, pdf, http };
}

async function setup() {
	const v = makeApp();
	const z = makeZotero();
	z.addItem("AAAA1111", { title: "Residual Learning", creators: [{ firstName: "Jane", lastName: "Doe", creatorType: "author" }], date: "2021", DOI: "10.1/RES", extra: "Citation Key: doe2021" }, [z.pdf("PDFA0001")]);
	z.children.set("PDFA0001", [z.annotation("ANNA0001", "first highlight", 1, "00000|000010|00000")]);
	z.addItem("BBBB2222", { title: "Second Paper", creators: [{ lastName: "Roe", creatorType: "author" }] });
	const plugin = new relay.default(v.app);
	plugin.loadData = async () => null;
	plugin.saveData = async () => {};
	await plugin.loadSettings();
	plugin.confirms = [];
	plugin.confirmAnswer = true;
	plugin.confirmUpdates = async (planned) => {
		plugin.confirms.push(planned.map((p) => ({ path: p.path, kept: p.stats.blocksKept, added: p.stats.annotationsAdded, update: !!p.file && !p.unchanged })));
		return plugin.confirmAnswer;
	};
	const client = new relay.ZoteroClient("local", "0", "", z.http, async () => {});
	const run = (keys, format = plugin.settings.importFormats[0]) => plugin.run(client, relay.USER_LIBRARY, keys, format);
	return { v, z, plugin, client, run };
}

test("import, edit, move, re-import: personal text kept, no duplicates, backups made", async () => {
	const { v, z, plugin, run } = await setup();
	let results = await run(["AAAA1111"]);
	assert.deepEqual(results.map((r) => [r.status, r.path]), [["created", "Literature/doe2021.md"]]);
	const v1 = v.get("Literature/doe2021.md");
	assert.match(v1, /zotero-key: "AAAA1111"/);
	assert.match(v1, /zotero-library: "user"/);
	assert.match(v1, /doi: "10.1\/res"/);
	assert.match(v1, /zotero-web: "https:\/\/www.zotero.org\/users\/19250754\/items\/AAAA1111"/);
	assert.equal(plugin.confirms.length, 0, "creating a note needs no confirmation");

	// The user writes in Findings, adds a property, then renames and moves the note.
	v.put("Literature/doe2021.md", v1.replace("%% begin findings %%\n\n%% end findings %%", "%% begin findings %%\nIdentity shortcuts help.\n%% end findings %%").replace("---\ntitle:", "---\nstatus: reading\ntitle:"));
	v.move("Literature/doe2021.md", "Reading/Doe 2021 residual.md");
	// A new highlight arrives in Zotero.
	z.children.get("PDFA0001").push(z.annotation("ANNA0002", "second highlight", 2, "00001|000010|00000"));

	await plugin.updateAll.call(Object.assign(Object.create(plugin), { connect: async () => ({ client: new relay.ZoteroClient("local", "0", "", z.http), note: "" }), showResults: (r) => (results = r) }));
	assert.deepEqual(results.map((r) => [r.status, r.path]), [["updated", "Reading/Doe 2021 residual.md"]]);
	assert.deepEqual(plugin.confirms.at(-1), [{ path: "Reading/Doe 2021 residual.md", kept: 4, added: 1, update: true }]);
	const v2 = v.get("Reading/Doe 2021 residual.md");
	assert.match(v2, /%% begin findings %%\nIdentity shortcuts help.\n%% end findings %%/);
	assert.match(v2, /status: reading/);
	assert.equal((v2.match(/first highlight/g) || []).length, 1);
	assert.equal((v2.match(/second highlight/g) || []).length, 1);
	assert.equal((v2.match(/%% Import Date/g) || []).length, 1);
	assert.ok(!v.get("Literature/doe2021.md"), "no duplicate note at the original path");
	const backups = [...v.hidden.keys()].filter((k) => k.startsWith(".zotero-relay/backups/Reading__Doe 2021 residual/"));
	assert.equal(backups.length, 1);
	assert.match(v.hidden.get(backups[0]), /Identity shortcuts help/);

	// Importing again from search finds the moved note by identity; nothing changes.
	results = await run(["AAAA1111"]);
	assert.deepEqual(results.map((r) => [r.status, r.path]), [["unchanged", "Reading/Doe 2021 residual.md"]]);
	const v3 = v.get("Reading/Doe 2021 residual.md");
	assert.equal(relay.stripImportFooters(v3), relay.stripImportFooters(v2), "only the import date changes");
	assert.ok(relay.parseImportFooter(v3).isSameOrAfter(relay.parseImportFooter(v2)));
	assert.equal(plugin.confirms.length, 1, "no confirmation when only the date changes");
	assert.equal([...v.hidden.keys()].filter((k) => k.startsWith(".zotero-relay/backups/Reading__")).length, 1, "and no extra backup");
	assert.equal(v.getMarkdownFiles?.length, undefined);
	assert.equal([...v.files.keys()].filter((p) => p.endsWith(".md")).length, 1);
});

test("only the last 5 backups per note are kept", async () => {
	const { v, z, run } = await setup();
	await run(["AAAA1111"]);
	for (let i = 0; i < 7; i++) {
		z.children.get("PDFA0001").push(z.annotation(`ANNX000${i}`, `extra ${i}`, 3, `00002|0000${i}0|00000`));
		await run(["AAAA1111"]);
		await new Promise((r) => setTimeout(r, 2));
	}
	assert.equal([...v.hidden.keys()].filter((k) => k.includes("Literature__doe2021/")).length, 5);
});

test("a failed render leaves the note and its date untouched", async () => {
	const { v, plugin, run } = await setup();
	await run(["AAAA1111"]);
	const before = v.get("Literature/doe2021.md");
	v.put("Templates/broken.md", "{{ title }}\n{{ nothing() }}");
	const results = await run(["AAAA1111"], { ...plugin.settings.importFormats[0], templatePath: "Templates/broken.md" });
	assert.equal(results[0].status, "failed");
	assert.match(results[0].message, /Templates\/broken.md, line 2/);
	assert.equal(v.get("Literature/doe2021.md"), before);
	assert.equal(v.hidden.size, 0, "no backup either, because nothing was written");
});

test("a template that can't be parsed stops before anything is fetched or written", async () => {
	const { v, plugin, run } = await setup();
	v.put("Templates/macro.md", "{% macro x() %}{% endmacro %}");
	stub.notices.length = 0;
	const results = await run(["AAAA1111"], { ...plugin.settings.importFormats[0], templatePath: "Templates/macro.md" });
	assert.deepEqual(results, []);
	assert.match(stub.notices.at(-1), /Templates\/macro.md, line 1.*macro/);
	assert.equal(v.writes.length, 0);
});

test("malformed markers or a malformed date skip the note with the line number", async () => {
	const { v, run } = await setup();
	await run(["AAAA1111"]);
	const good = v.get("Literature/doe2021.md");
	const broken = good.replace("%% end data %%", "");
	v.put("Literature/doe2021.md", broken);
	let results = await run(["AAAA1111"]);
	assert.equal(results[0].status, "skipped");
	assert.match(results[0].message, /nothing is lost.*line \d+/);
	assert.equal(v.get("Literature/doe2021.md"), broken);
	const badDate = good.replace(/%% Import Date: .* %%/, "%% Import Date: yesterday %%");
	v.put("Literature/doe2021.md", badDate);
	results = await run(["AAAA1111"]);
	assert.equal(results[0].status, "skipped");
	assert.equal(v.get("Literature/doe2021.md"), badDate);
});

test("cancelling the confirmation writes nothing", async () => {
	const { v, z, plugin, run } = await setup();
	await run(["AAAA1111"]);
	const before = v.get("Literature/doe2021.md");
	z.children.get("PDFA0001").push(z.annotation("ANNA0003", "late highlight", 4, "00003|000010|00000"));
	plugin.confirmAnswer = false;
	const results = await run(["AAAA1111"]);
	assert.equal(results[0].status, "cancelled");
	assert.equal(v.get("Literature/doe2021.md"), before);
	assert.equal(v.hidden.size, 0);
});

test("a Zotero Integration note is found by its zotero://select link and keeps its persist text", async () => {
	const { v, plugin, run } = await setup();
	v.put("Old/Doe.md", "---\nrating: 4\n---\n# Residual Learning\n[Zotero](zotero://select/library/items/AAAA1111)\n\n%% begin notes %%\nmy old notes\n%% end notes %%\n\n%% Import Date: 2024-01-01T00:00:00.000+00:00 %%\n");
	const zi = { name: "ZI", outputPath: "ZI/{{citekey}}.md", templatePath: "Templates/zi.md", cslStyle: "" };
	v.put("Templates/zi.md", "# {{title}}\n[Zotero]({{desktopURI}})\n\n{% persist \"notes\" %}{% set fresh = annotations | filterby(\"date\", \"dateafter\", lastImportDate) %}{% if fresh.length %}\n### New since {{ lastImportDate | format(\"YYYY-MM-DD\") }}\n{% for a in fresh %}- {{a.annotatedText}}\n{% endfor %}{% endif %}{% endpersist %}\n");
	const results = await run(["AAAA1111"], zi);
	assert.deepEqual(results.map((r) => [r.status, r.path]), [["updated", "Old/Doe.md"]]);
	assert.equal(plugin.confirms.length, 1);
	const out = v.get("Old/Doe.md");
	assert.match(out, /%% begin notes %%\nmy old notes\n### New since 2024-01-01\n- first highlight\n%% end notes %%/);
	assert.match(out, /rating: 4/);
	assert.match(out, /zotero-key: "AAAA1111"/);
	assert.match(out, /zotero-format: "ZI"/);
	assert.ok(!v.get("ZI/doe2021.md"));
});

test("two notes linking to the same item are ambiguous, not guessed", async () => {
	const { v, run } = await setup();
	v.put("A.md", "see zotero://select/library/items/AAAA1111");
	v.put("B.md", "also zotero://select/library/items/AAAA1111");
	const results = await run(["AAAA1111"]);
	assert.equal(results[0].status, "skipped");
	assert.match(results[0].message, /Several notes match by zotero:\/\/select link: A.md, B.md/);
	assert.equal(v.get("A.md"), "see zotero://select/library/items/AAAA1111");
});

test("a note that already belongs to another item is never matched by link", async () => {
	const { v, run } = await setup();
	v.put("Other.md", '---\nzotero-key: "BBBB2222"\nzotero-library: "user"\n---\nCites zotero://select/library/items/AAAA1111');
	const results = await run(["AAAA1111"]);
	assert.deepEqual(results.map((r) => [r.status, r.path]), [["created", "Literature/doe2021.md"]]);
	assert.match(v.get("Other.md"), /Cites zotero/);
});

test("a note named after the citekey is matched (third tier)", async () => {
	const { v, plugin, run } = await setup();
	v.put("Literature/doe2021.md", "notes I made by hand");
	const results = await run(["AAAA1111"]);
	assert.deepEqual(results.map((r) => [r.status, r.path]), [["updated", "Literature/doe2021.md"]]);
	assert.equal(plugin.confirms.length, 1, "matched by file name, so the update is confirmed first");
	const out = v.get("Literature/doe2021.md");
	assert.match(out, /%% begin previous note text %%\nnotes I made by hand\n%% end previous note text %%/);
	// And it stays put on the next import.
	const again = await run(["AAAA1111"]);
	assert.equal(again[0].status, "unchanged");
	assert.equal((v.get("Literature/doe2021.md").match(/notes I made by hand/g) || []).length, 1);
});

test("filename collisions get a numeric suffix and are reported", async () => {
	const { v, plugin, run } = await setup();
	v.put("Papers/Residual Learning.md", "an unrelated note");
	const byTitle = { ...plugin.settings.importFormats[0], outputPath: "Papers/{{title}}.md" };
	const results = await run(["AAAA1111"], byTitle);
	assert.deepEqual(results.map((r) => [r.status, r.path]), [["created", "Papers/Residual Learning 2.md"]]);
	assert.match(results[0].message, /already exists/);
	assert.equal(v.get("Papers/Residual Learning.md"), "an unrelated note");
});

test("partial batch failures give a result per item", async () => {
	const { v, run } = await setup();
	const results = await run(["AAAA1111", "ZZZZ9999", "BBBB2222"]);
	assert.deepEqual(results.map((r) => r.status).sort(), ["created", "created", "failed"]);
	const failed = results.find((r) => r.status === "failed");
	assert.match(failed.message, /could not find that item/);
	assert.ok(v.get("Literature/BBBB2222.md"), "an item without a citekey uses its item key");
	assert.equal(relay.summarize(results), "Imported 2 notes · 1 annotation · 0 persist blocks kept · 1 need attention");
});
