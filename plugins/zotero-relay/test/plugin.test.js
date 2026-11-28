"use strict";
require("./obsidian-stub");
const test = require("node:test");
const assert = require("node:assert/strict");
const relay = require("../build/main.js");
const { makeOracle } = require("./oracle");
const { makeContext } = require("./fixtures/context");
const { moment } = require("./obsidian-stub");

const identity = { "zotero-key": "ABCD1234", "zotero-library": "user", citekey: "he2016deep", doi: "10.1109/cvpr.2016.90", "zotero-uri": "zotero://select/library/items/ABCD1234", "zotero-web": "" };

/* ---------- Preservation ---------- */

test("persist markers: valid blocks are read by id", () => {
	const blocks = relay.parsePersistBlocks("a\n%% begin one %%\nmine\n%% end one %%\n%% begin two words %%x%% end two words %%");
	assert.equal(blocks.get("one"), "\nmine\n");
	assert.equal(blocks.get("two words"), "x");
});

test("persist markers: ambiguous notes are reported with the line", () => {
	const cases = [
		["x\n%% end a %%", 2, /no matching begin/],
		["%% begin a %%\n%% end a %%\n%% begin a %%\n%% end a %%", 3, /more than once/],
		["%% begin a %%\n%% begin b %%\n%% end b %%\n%% end a %%", 2, /nested/],
		["\n\n%% begin a %%\nno end", 3, /never closed/],
		["%% begin a %%\n%% end b %%", 2, /closes "a"/],
	];
	for (const [text, line, re] of cases) {
		assert.throws(() => relay.parsePersistBlocks(text), (e) => e instanceof relay.AmbiguousNoteError && e.line === line && re.test(e.message), text);
	}
});

test("import footer: current, legacy, malformed, missing", () => {
	assert.equal(relay.parseImportFooter("x\n%% Import Date: 2026-03-01T10:00:00.000+00:00 %%\n").toISOString(), "2026-03-01T10:00:00.000Z");
	assert.equal(relay.parseImportFooter("x\n%% Export Date: 2025-01-02T03:04:05Z %%").toISOString(), "2025-01-02T03:04:05.000Z");
	assert.throws(() => relay.parseImportFooter("a\nb\n%% Import Date: last tuesday %%"), (e) => e instanceof relay.AmbiguousNoteError && e.line === 3);
	assert.equal(relay.parseImportFooter("no footer"), null);
});

async function renderDefault(ctx, existing) {
	const engine = new relay.TemplateEngine({ read: async () => null });
	const tpl = await engine.load(relay.DEFAULT_TEMPLATE_PATH, relay.DEFAULT_TEMPLATE);
	const persist = { existing, used: new Set() };
	return { rendered: engine.render(tpl, ctx, persist), persist };
}

test("default template renders identically in real Nunjucks", async () => {
	for (const ctx of [() => makeContext(), () => makeContext({ annotations: [], markdownNotes: "", abstractNote: "" })]) {
		const { rendered } = await renderDefault(ctx(), new Map());
		const oracle = makeOracle({ default: relay.DEFAULT_TEMPLATE }).render("default", ctx());
		assert.equal(rendered, oracle);
	}
});

test("re-importing twice keeps personal text and creates no duplicates", async () => {
	// First import
	const first = await renderDefault(makeContext({ isFirstImport: true }), new Map());
	const v1 = relay.composeNote(first.rendered, null, new Map(), first.persist.used, identity, moment("2026-03-01T00:00:00Z")).content;
	assert.match(v1, /^---\n[\s\S]*zotero-key: "ABCD1234"[\s\S]*\n---\n/);
	assert.match(v1, /%% Import Date: .* %%\n$/);
	// The user writes in Method, adds a property, and a new annotation arrives.
	const edited = v1.replace("%% begin method %%\n\n%% end method %%", "%% begin method %%\nRandomised trial, n=40.\n%% end method %%").replace("---\ntitle:", "---\nstatus: read\ntitle:");
	const ctx2 = makeContext();
	ctx2.annotations.push({ ...ctx2.annotations[0], key: "ANN00009", annotatedText: "A brand new highlight" });
	const blocks2 = relay.parsePersistBlocks(edited);
	const second = await renderDefault(ctx2, blocks2);
	const v2 = relay.composeNote(second.rendered, edited, blocks2, second.persist.used, identity, moment("2026-04-01T00:00:00Z"));
	assert.match(v2.content, /%% begin method %%\nRandomised trial, n=40.\n%% end method %%/);
	assert.match(v2.content, /status: read/);
	assert.equal(v2.stats.propertiesKept, 1);
	assert.equal(v2.stats.blocksKept, 4);
	assert.equal((v2.content.match(/A brand new highlight/g) || []).length, 1);
	assert.equal((v2.content.match(/Deep residual learning eases training/g) || []).length, 1);
	assert.equal((v2.content.match(/%% Import Date/g) || []).length, 1);
	// Third import with nothing new: body identical apart from the footer.
	const blocks3 = relay.parsePersistBlocks(v2.content);
	const third = await renderDefault(ctx2, blocks3);
	const v3 = relay.composeNote(third.rendered, v2.content, blocks3, third.persist.used, identity, moment("2026-05-01T00:00:00Z"));
	assert.equal(relay.stripImportFooters(v3.content), relay.stripImportFooters(v2.content));
});

test("deleted annotations drop out; text inside persist blocks stays", async () => {
	const first = await renderDefault(makeContext(), new Map());
	const v1 = relay.composeNote(first.rendered, null, new Map(), first.persist.used, identity, moment()).content;
	const edited = v1.replace("%% begin gaps %%\n\n%% end gaps %%", "%% begin gaps %%\nQuote: 152 layers\n%% end gaps %%");
	const ctx = makeContext();
	ctx.annotations = ctx.annotations.filter((a) => a.key !== "ANN00003");
	const blocks = relay.parsePersistBlocks(edited);
	const again = await renderDefault(ctx, blocks);
	const v2 = relay.composeNote(again.rendered, edited, blocks, again.persist.used, identity, moment()).content;
	assert.ok(!/- 152 layers/.test(v2));
	assert.match(v2, /Quote: 152 layers/);
});

test("persist blocks the template no longer has are kept at the end", () => {
	const old = "---\na: 1\n---\n%% begin legacy %%\nkeep me\n%% end legacy %%\n";
	const blocks = relay.parsePersistBlocks(old);
	const out = relay.composeNote("---\ntitle: x\n---\nbody\n", old, blocks, new Set(), identity, moment());
	assert.match(out.content, /%% begin legacy %%\nkeep me\n%% end legacy %%/);
	assert.deepEqual(out.stats.orphanBlocks, ["legacy"]);
});

test("a template that renders broken markers is a template error, not a write", () => {
	assert.throws(() => relay.composeNote("%% begin a %%", null, new Map(), new Set(), identity, moment()), relay.TemplateError);
});

test("frontmatter merge: identity wins, user keys stay, template keys refresh", () => {
	const { yaml, kept } = relay.mergeFrontmatter('title: "New"\nzotero-key: "WRONG"\ntags:\n  - a\n  - b', 'title: "Old"\nrating: 5\naliases:\n  - x\n# comment\nzotero-key: "OLD"', identity);
	assert.match(yaml, /^title: "New"/);
	assert.match(yaml, /zotero-key: "ABCD1234"/);
	assert.ok(!/WRONG|OLD/.test(yaml));
	assert.match(yaml, /tags:\n  - a\n  - b/);
	assert.match(yaml, /rating: 5/);
	assert.match(yaml, /aliases:\n  - x/);
	assert.equal(kept, 2);
	assert.ok(!/doi: ""/.test(relay.mergeFrontmatter("", null, { ...identity, doi: "" }).yaml));
});

test("output paths are cleaned for every platform and kept in the vault", () => {
	assert.equal(relay.cleanNotePath('Literature/He: "Deep" <res>? | *net*.md'), "Literature/He Deep res net.md");
	assert.equal(relay.cleanNotePath("../../etc/passwd"), "etc/passwd.md");
	assert.equal(relay.cleanNotePath("/abs/path/note. . "), "abs/path/note.md");
	assert.equal(relay.cleanNotePath(".obsidian/plugins/x"), "obsidian/plugins/x.md");
	assert.equal(relay.cleanNotePath("a\\b\\c.md"), "a/b/c.md");
	assert.equal(relay.cleanNotePath("  "), "");
	assert.equal(relay.withNumericSuffix("Literature/x.md", 2), "Literature/x 2.md");
});

/* ---------- Identity ---------- */

test("citekey matrix: native, Extra, both (native wins), neither", () => {
	assert.deepEqual(relay.resolveCitekey({ citationKey: "nat2020" }, "K"), { value: "nat2020", source: "native" });
	assert.deepEqual(relay.resolveCitekey({ citationKey: "", extra: "tex.x: 1\nCitation Key: ext2020\nCitation Key: second" }, "K"), { value: "ext2020", source: "extra" });
	assert.deepEqual(relay.resolveCitekey({ citationKey: "nat2020", extra: "Citation Key: ext2020" }, "K"), { value: "nat2020", source: "native" });
	assert.deepEqual(relay.resolveCitekey({ extra: "" }, "ABCD1234"), { value: "ABCD1234", source: "item-key" });
});

test("DOIs are normalised", () => {
	assert.equal(relay.normalizeDoi("https://doi.org/10.1109/CVPR.2016.90"), "10.1109/cvpr.2016.90");
	assert.equal(relay.normalizeDoi("doi: 10.1/ABC "), "10.1/abc");
	assert.equal(relay.normalizeDoi("http://dx.doi.org/10.5/X"), "10.5/x");
	assert.equal(relay.normalizeDoi(undefined), "");
});

test("zotero://select links: library, group, legacy id and citekey forms", () => {
	const links = relay.selectLinks("[a](zotero://select/library/items/ABCD1234) zotero://select/groups/42/items/EFGH5678 zotero://select/items/1_IJKL9012 zotero://select/items/3_MNOP3456 zotero://select/items/@smith2020)");
	assert.deepEqual(links, [
		{ library: "user", key: "ABCD1234", citekey: "" },
		{ library: "group:42", key: "EFGH5678", citekey: "" },
		{ library: "user", key: "IJKL9012", citekey: "" },
		{ library: "", key: "", citekey: "smith2020" },
	]);
});

test("colour categories match Zotero Integration's names for Zotero's palette", () => {
	const palette = { "#ffd400": "Yellow", "#ff6666": "Red", "#5fb236": "Green", "#2ea8e5": "Blue", "#a28ae5": "Purple", "#e56eee": "Magenta", "#f19837": "Orange", "#aaaaaa": "Gray", "#000000": "Black", "#ffffff": "White", "#00ffff": "Cyan" };
	for (const [hex, name] of Object.entries(palette)) assert.equal(relay.colorCategory(hex), name, hex);
	assert.equal(relay.colorCategory("nope"), "");
});

test("text cleanup rejoins hyphenation and replaces ligatures", () => {
	assert.equal(relay.cleanText("eﬃcient learn-\ning and identiﬁcation"), "efficient learning and identification");
	assert.equal(relay.cleanText("residual learn- ing"), "residual learning");
});

/* ---------- Data adapter ---------- */

function zitem(key, data, extra = {}) {
	return { key, library: { type: "user", id: 0 }, links: {}, meta: {}, data: { key, ...data }, ...extra };
}

test("data adapter: Zotero JSON becomes Zotero Integration-style variables", () => {
	const item = zitem("ABCD1234", { itemType: "journalArticle", title: "T", creators: [{ firstName: "Ada", lastName: "Lovelace", creatorType: "author" }, { name: "Org", creatorType: "editor" }], date: "March 2020", DOI: "https://doi.org/10.1/XY", tags: [{ tag: "machine learning" }, { tag: "ok", type: 1 }], collections: ["COLL0001"], extra: "Citation Key: love2020", publicationTitle: "J" }, { meta: { parsedDate: "2020-03" } });
	const pdf = zitem("PDF00001", { itemType: "attachment", contentType: "application/pdf", title: "Full Text PDF", linkMode: "imported_file", filename: "a.pdf" }, { links: { enclosure: { href: "file:///Users/x/Zotero/storage/PDF00001/a%20b.pdf" } } });
	const note = zitem("NOTE0001", { itemType: "note", note: "<p>Hello <strong>there</strong></p>" });
	const ann = (key, page, sort, color, type = "highlight", extra = {}) => zitem(key, { itemType: "annotation", annotationType: type, annotationText: `text ${key}`, annotationComment: "", annotationColor: color, annotationPageLabel: String(page), annotationSortIndex: sort, annotationPosition: JSON.stringify({ pageIndex: page - 1 }), dateAdded: "2026-01-01T00:00:00Z", dateModified: "2026-01-02T00:00:00Z", tags: [], ...extra });
	const data = relay.buildTemplateData({
		lib: relay.USER_LIBRARY,
		item,
		children: [pdf, note],
		annotations: new Map([["PDF00001", [ann("B0000002", 3, "00002|000100|00010", "#ff6666"), ann("A0000001", 1, "00000|000050|00010", "#ffd400"), ann("C0000003", 3, "00002|000010|00010", "#2ea8e5", "image")]]]),
		collections: new Map([["COLL0001", "Reading"]]),
		webUserId: "123",
		importDate: moment("2026-11-29T00:00:00Z"),
		lastImportDate: null,
		isFirstImport: true,
		textCleanup: false,
		htmlToMd: require("./obsidian-stub").htmlToMarkdown,
	});
	assert.equal(data.citekey, "love2020");
	assert.equal(data.authors, "Ada Lovelace");
	assert.equal(data.year, "2020");
	assert.equal(data.doi, "10.1/xy");
	assert.equal(data.hashTags, "#machine-learning #ok");
	assert.deepEqual(data.collections, ["Reading"]);
	assert.equal(data.markdownNotes, "Hello **there**");
	assert.equal(data.publicationTitle, "J");
	assert.equal(data.desktopURI, "zotero://select/library/items/ABCD1234");
	assert.equal(data.webURI, "https://www.zotero.org/users/123/items/ABCD1234");
	assert.equal(data.pdfZoteroLink, "[Full Text PDF](zotero://open-pdf/library/items/PDF00001)");
	assert.equal(data.attachments[0].path, "/Users/x/Zotero/storage/PDF00001/a b.pdf");
	assert.deepEqual(data.annotations.map((a) => a.key), ["A0000001", "C0000003", "B0000002"]);
	assert.deepEqual(data.annotations.map((a) => a.colorCategory), ["Yellow", "Blue", "Red"]);
	assert.equal(data.annotations[0].page, 1);
	assert.equal(data.annotations[0].desktopURI, "zotero://open-pdf/library/items/PDF00001?page=1&annotation=A0000001");
	assert.equal(data.annotations[1].type, "image");
	assert.ok(moment.isMoment(data.annotations[0].date));
	assert.equal(data.isFirstImport, true);
	assert.equal(data.lastImportDate.valueOf(), 0);
	assert.ok(moment.isMoment(data.lastExportDate));
});

test("data adapter: group libraries use group URIs", () => {
	const lib = { type: "group", id: "42", name: "Lab" };
	const id = relay.identityOf(lib, zitem("ABCD1234", { itemType: "book", title: "x" }), "");
	assert.equal(id["zotero-library"], "group:42");
	assert.equal(id["zotero-uri"], "zotero://select/groups/42/items/ABCD1234");
	assert.equal(id["zotero-web"], "https://www.zotero.org/groups/42/items/ABCD1234");
});

/* ---------- Client ---------- */

function fakeHttp(routes) {
	const calls = [];
	const fn = async (url, headers) => {
		calls.push({ url, headers });
		for (const [re, handler] of routes) if (re.test(url)) return handler(url, calls.length);
		throw new Error(`net::ERR_CONNECTION_REFUSED ${url}`);
	};
	fn.calls = calls;
	return fn;
}
const json = (body, status = 200, headers = {}) => ({ status, headers, text: JSON.stringify(body) });

test("client: pages with an explicit limit until Total-Results", async () => {
	const all = Array.from({ length: 230 }, (_, i) => ({ key: `K${i}`, data: { key: `K${i}`, itemType: "note" } }));
	const http = fakeHttp([[/children/, (url) => {
		const u = new URL(url);
		const start = Number(u.searchParams.get("start"));
		const limit = Number(u.searchParams.get("limit"));
		return json(all.slice(start, start + limit), 200, { "total-results": "230" });
	}]]);
	const client = new relay.ZoteroClient("local", "0", "", http, async () => {});
	const kids = await client.children(relay.USER_LIBRARY, "ABCD1234");
	assert.equal(kids.length, 230);
	assert.equal(http.calls.length, 3);
	assert.ok(http.calls.every((c) => /limit=100/.test(c.url)));
	assert.ok(http.calls.every((c) => c.headers["Zotero-API-Version"] === "3"));
});

test("client: search uses limit 50 and drops notes and attachments", async () => {
	const http = fakeHttp([[/items\/top/, () => json([{ key: "A", data: { key: "A", itemType: "book" } }, { key: "B", data: { key: "B", itemType: "note" } }])]]);
	const client = new relay.ZoteroClient("local", "0", "", http);
	const items = await client.search(relay.USER_LIBRARY, "deep");
	assert.deepEqual(items.map((i) => i.key), ["A"]);
	assert.match(http.calls[0].url, /limit=50/);
	assert.match(http.calls[0].url, /^http:\/\/localhost:23119\/api\/users\/0\/items\/top\?q=deep/);
});

test("client: 429 waits for Retry-After, Backoff delays later requests", async () => {
	const waits = [];
	let n = 0;
	const http = fakeHttp([[/./, () => (++n === 1 ? json({}, 429, { "retry-after": "3" }) : json([], 200, { backoff: "5" }))]]);
	const client = new relay.ZoteroClient("web", "123", "SECRETKEY", http, async (ms) => waits.push(ms));
	await client.getJson("/users/123/items");
	assert.deepEqual(waits, [3000]);
	assert.equal(http.calls[0].headers["Zotero-API-Key"], "SECRETKEY");
	await client.getJson("/users/123/items");
	assert.equal(waits.length, 2);
	assert.ok(waits[1] > 4000 && waits[1] <= 5000);
});

test("client: never more than 4 requests at once", async () => {
	let active = 0;
	let peak = 0;
	const http = async () => {
		active++;
		peak = Math.max(peak, active);
		await new Promise((r) => setTimeout(r, 5));
		active--;
		return json([]);
	};
	const client = new relay.ZoteroClient("local", "0", "", http);
	await Promise.all(Array.from({ length: 12 }, () => client.getJson("/x")));
	assert.equal(peak, 4);
});

test("client: distinct errors", async () => {
	const kinds = async (kind, status) => {
		const client = new relay.ZoteroClient(kind, "1", "k", async () => json({}, status), async () => {});
		try {
			await client.getJson("/x");
		} catch (e) {
			return e.kind;
		}
	};
	assert.equal(await kinds("local", 403), "local-off");
	assert.equal(await kinds("web", 401), "key-rejected");
	assert.equal(await kinds("web", 403), "no-permission");
	assert.equal(await kinds("web", 404), "not-found");
	assert.equal(await kinds("web", 429), "rate-limited");
	const refused = new relay.ZoteroClient("local", "0", "", async () => { throw new Error("net::ERR_CONNECTION_REFUSED"); });
	await assert.rejects(() => refused.getJson("/x"), (e) => e.kind === "not-running");
	const offline = new relay.ZoteroClient("web", "1", "k", async () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); });
	await assert.rejects(() => offline.getJson("/x"), (e) => e.kind === "offline");
});

test("auto mode in all four states", async () => {
	const keyRoute = [/api\.zotero\.org\/keys\//, () => json({ userID: 555 })];
	// 1. local on (200)
	let r = await relay.connect("auto", "KEY", "", false, fakeHttp([[/localhost/, () => json([])], keyRoute]));
	assert.equal(r.client.kind, "local");
	// 2. local off (403): notice, then web because a key is set; without a key, a local-off error
	let warned = false;
	r = await relay.connect("auto", "KEY", "", false, fakeHttp([[/localhost/, () => ({ status: 403, headers: {}, text: "Local API is not enabled" })], keyRoute]), () => (warned = true));
	assert.equal(r.client.kind, "web");
	assert.equal(r.client.userId, "555");
	assert.ok(warned);
	await assert.rejects(() => relay.connect("auto", "", "", false, fakeHttp([[/localhost/, () => ({ status: 403, headers: {}, text: "" })]])), (e) => e.kind === "local-off");
	// 3. Zotero closed: web with a key, a clear error without
	r = await relay.connect("auto", "KEY", "77", false, fakeHttp([]));
	assert.equal(r.client.kind, "web");
	assert.equal(r.client.userId, "77");
	await assert.rejects(() => relay.connect("auto", "", "", false, fakeHttp([])), (e) => e.kind === "not-running");
	// 3b. Zotero hanging: the 750 ms probe times out
	const started = Date.now();
	r = await relay.connect("auto", "KEY", "77", false, async (url) => (/localhost/.test(url) ? new Promise(() => {}) : json({})));
	assert.equal(r.client.kind, "web");
	assert.ok(Date.now() - started < 1500);
	// 4. mobile: no probe at all
	const http = fakeHttp([keyRoute]);
	r = await relay.connect("auto", "KEY", "", true, http);
	assert.equal(r.client.kind, "web");
	assert.ok(!http.calls.some((c) => /localhost/.test(c.url)));
	await assert.rejects(() => relay.connect("auto", "", "", true, fakeHttp([])), (e) => e.kind === "no-key");
	// Desktop only and web only
	await assert.rejects(() => relay.connect("desktop", "KEY", "1", false, fakeHttp([])), (e) => e.kind === "not-running");
	r = await relay.connect("web", "KEY", "1", false, fakeHttp([[/localhost/, () => json([])]]));
	assert.equal(r.client.kind, "web");
});

test("API keys are masked", () => {
	assert.equal(relay.maskKey("abcdefghijklmnopqrstuvwx"), "••••••••••••••••••••uvwx");
	assert.equal(relay.maskKey(""), "(none)");
});

/* ---------- Migration and Template Doctor ---------- */

test("migration plan: formats, cite formats, skipped and ignored settings", () => {
	const plan = relay.planMigration({
		noteImportFolder: "Zotero",
		pdfExportImageDPI: 120,
		pdfExportImageOCR: true,
		database: "Zotero",
		exportFormats: [
			{ name: "Lit", outputPathTemplate: "Lit/{{citekey}}.md", templatePath: "Templates/lit.md", cslStyle: "apa", imageOutputPathTemplate: "img/{{citekey}}/" },
			{ name: "Old", headerTemplatePath: "h.md", annotationTemplatePath: "a.md" },
		],
		citeFormats: [{ name: "P", format: "pandoc" }, { name: "F", format: "formatted-citation", cslStyle: "ieee" }, { name: "B", format: "formatted-bibliography", cslStyle: "chicago-author-date" }, { name: "L", format: "latex" }],
	});
	assert.deepEqual(plan.importFormats, [{ name: "Lit", outputPath: "Lit/{{citekey}}.md", templatePath: "Templates/lit.md", cslStyle: "apa" }]);
	assert.deepEqual(plan.citeFormats.map((c) => c.kind), ["pandoc", "formatted"]);
	assert.equal(plan.bibliographyStyle, "chicago-author-date");
	assert.ok(plan.skipped.some((s) => s.name === "Old" && /header/.test(s.reason)));
	assert.ok(plan.skipped.some((s) => s.name === "L"));
	assert.deepEqual(plan.ignored.map((i) => i.key).sort(), ["database", "pdfExportImageDPI", "pdfExportImageOCR"]);
	assert.equal(plan.noteFolder, "Zotero");
	const merged = relay.applyMigration([{ name: "Lit" }, { name: "Mine" }], [{ name: "Lit" }], "merge");
	assert.deepEqual(merged.map((f) => f.name), ["Lit", "Mine", "Lit (2)"]);
	assert.deepEqual(relay.applyMigration([{ name: "Mine" }], [{ name: "Lit" }], "replace").map((f) => f.name), ["Lit"]);
});

test("Template Doctor lists every problem line, not just the first", () => {
	const { issues, notes } = relay.scanTemplate("ok {{ title }}\n{% macro m() %}x{% endmacro %}\n{{ title | slugify }}\n{% extends 'b' %}\n{{ x is weird }}\n![[{{annotation.imageRelativePath}}]]");
	assert.deepEqual(issues.map((i) => [i.line, i.construct]), [[2, "macro"], [2, "endmacro"], [3, "filter slugify"], [4, "extends"], [5, "is weird"]]);
	assert.ok(issues.every((i) => i.workaround));
	assert.equal(notes.length, 1);
	assert.deepEqual(relay.scanTemplate(relay.DEFAULT_TEMPLATE).issues, []);
	assert.equal(relay.scanTemplate("{% if x %}").issues[0].construct, "endif");
});

test("unformatted fallbacks are author-year", () => {
	const item = zitem("K", { itemType: "journalArticle", title: "Paper", creators: [{ lastName: "A", creatorType: "author" }, { lastName: "B", creatorType: "author" }, { lastName: "C", creatorType: "author" }], date: "2019", publicationTitle: "J", DOI: "10.1/X" });
	assert.equal(relay.plainCitation(item), "(A et al., 2019)");
	assert.equal(relay.plainReference(item), "A et al. (2019). Paper. *J*. https://doi.org/10.1/x");
});

test("batch summary", () => {
	assert.equal(
		relay.summarize([
			{ status: "created", annotations: 5, blocksKept: 0 },
			{ status: "updated", annotations: 7, blocksKept: 2 },
			{ status: "created", annotations: 0, blocksKept: 0 },
			{ status: "failed" },
		]),
		"Imported 3 notes · 12 annotations · 2 persist blocks kept · 1 need attention",
	);
});

test("format reads the dates people type into Zotero", async () => {
	const engine = new relay.TemplateEngine({ read: async () => null });
	const cases = { "2016-06": "2016", "June 2016": "2016", "Jun 3, 2016": "2016", "6/2016": "2016", "3 March 2020": "2020", "2020": "2020", "sometime": "" };
	for (const [date, year] of Object.entries(cases)) assert.equal(await engine.renderString('{{ date | format("YYYY") }}', { date }), year, date);
});
