"use strict";
require("./obsidian-stub");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const relay = require("../build/main.js");
const { makeOracle } = require("./oracle");
const { makeContext } = require("./fixtures/context");

const dir = path.join(__dirname, "fixtures", "templates");
const files = {};
for (const name of fs.readdirSync(dir)) files[`templates/${name}`] = fs.readFileSync(path.join(dir, name), "utf8");

const source = { read: async (p) => (p in files ? files[p] : null) };

async function renderRelay(name, context, persist) {
	const engine = new relay.TemplateEngine(source);
	const tpl = await engine.load(name);
	return engine.render(tpl, context, persist || null);
}

function renderOracle(name, context, persist) {
	return makeOracle(files, persist).render(name, context);
}

const contexts = {
	update: () => makeContext(),
	first: () => makeContext({ isFirstImport: true, lastImportDate: require("./obsidian-stub").moment(0), lastExportDate: require("./obsidian-stub").moment(0) }),
	empty: () => makeContext({ annotations: [], tags: [], creators: [{ name: "Anon", creatorType: "author" }], collections: [], notes: [], markdownNotes: "", attachments: [] }),
};

for (const name of Object.keys(files).filter((n) => !n.includes("include-annotation") && !n.includes("include-footer"))) {
	for (const [label, make] of Object.entries(contexts)) {
		test(`golden: ${name} (${label})`, async () => {
			const persist = () => ({ existing: new Map(), used: new Set() });
			const expected = renderOracle(name, make(), persist());
			const actual = await renderRelay(name, make(), persist());
			assert.equal(actual, expected);
		});
	}
}

test("golden: persist keeps existing text and appends new render", async () => {
	const existing = () => ({ existing: new Map([["notes", "\nMy own words.\n"], ["annotations", "\n- old highlight\n"]]), used: new Set() });
	const expected = renderOracle("templates/persist-new-annotations.md", makeContext(), existing());
	const actual = await renderRelay("templates/persist-new-annotations.md", makeContext(), existing());
	assert.equal(actual, expected);
	assert.match(actual, /%% begin notes %%\nMy own words.\n%% end notes %%/);
	assert.match(actual, /- old highlight\n+### Imported on/);
});

test("persist is stable when nothing new arrives", async () => {
	const ctx = () => makeContext({ lastImportDate: require("./obsidian-stub").moment("2027-01-01T00:00:00Z") });
	const state = () => ({ existing: new Map([["notes", "\nMine\n"], ["annotations", "\n- kept\n"]]), used: new Set() });
	const once = await renderRelay("templates/persist-new-annotations.md", ctx(), state());
	assert.match(once, /%% begin annotations %%\n- kept\n%% end annotations %%/);
});

const snippets = [
	"{{ a.b.c }}",
	"{{ 'x' if 0 }}|{{ [] | length }}|{{ {} | length }}",
	"{{ x | default('a') | upper }}",
	"{% if not items %}none{% endif %}",
	"{{ '%s' }} {{ 'it\\'s' }} {{ \"q\\\"q\" }}",
	"{{ 10 - 2 + 3 }} {{ 2 * 3 / 4 }} {{ 7 // 2 * 2 }}",
	"{{ -2 ** 2 }}",
	"{% for x in [1,2,3] %}{% if loop.first %}[{% endif %}{{ x }}{% if loop.last %}]{% endif %}{% endfor %}",
	"{% set x = 1 %}{% if true %}{% set x = 2 %}{% endif %}{{ x }}",
	"{% for i in [1] %}{% set y = 5 %}{% endfor %}[{{ y }}]",
	"{{ 'abc'[1] }} {{ items[0] }}",
	"{{ 'Hello' ~ ' ' ~ 'World' | upper }}",
	"{{ 1 == 1.0 }} {{ '1' == 1 }} {{ null == undefined }}",
	"  {%- if true -%}  x  {%- endif -%}  ",
	"{{- ' a ' -}}\n\n{#- c -#}\n\n{{ 'b' }}",
	"{{ 5 | string if false else 'n' }}",
	"{{ 'a,b,,c'.split(',') | length }}",
];
snippets.forEach((src, i) => {
	test(`snippet ${i}: ${src.slice(0, 40)}`, async () => {
		const name = `snippet-${i}`;
		const oracleFiles = { [name]: src };
		let expected;
		let expectedError = null;
		try {
			expected = makeOracle(oracleFiles).render(name, { items: [], x: undefined });
		} catch (e) {
			expectedError = e;
		}
		const engine = new relay.TemplateEngine({ read: async () => null });
		if (expectedError) {
			await assert.rejects(() => engine.renderString(src, { items: [] }, name));
		} else {
			assert.equal(await engine.renderString(src, { items: [] }, name), expected);
		}
	});
});

test("unsupported constructs stop with path, construct and line", async () => {
	const engine = new relay.TemplateEngine(source);
	for (const [src, construct, line] of [
		["a\n{% macro x() %}{% endmacro %}", "macro", 2],
		["{% extends 'base' %}", "extends", 1],
		["\n\n{% block body %}{% endblock %}", "block", 3],
		["{{ x | nonsense }}", "filter nonsense", 1],
		["{% import 'x' as y %}", "import", 1],
		["{% call foo() %}{% endcall %}", "call", 1],
		["{% if x %}\nunclosed", "endif", 2],
	]) {
		await assert.rejects(
			() => engine.renderString(src, {}, "Templates/t.md"),
			(e) => e instanceof relay.TemplateError && e.construct === construct && e.line === line && e.path === "Templates/t.md",
			`${src} -> ${construct} at ${line}`,
		);
	}
});

test("prototype access is blocked", async () => {
	const engine = new relay.TemplateEngine(source);
	for (const src of ["{{ x.__proto__ }}", "{{ x.constructor }}", "{{ x['constructor'] }}", "{{ ''.constructor.constructor('return 1')() }}", "{{ x.prototype }}", "{{ {} | setAttribute('__proto__', 1) }}", "{{ x | sort(attribute='constructor') | length }}"]) {
		let out;
		try {
			out = await engine.renderString(src, { x: { a: 1 } });
		} catch (e) {
			assert.ok(e instanceof relay.TemplateError, src);
			continue;
		}
		assert.ok(!/function|\[native/.test(out), `${src} leaked ${out}`);
	}
	assert.equal(await engine.renderString("{{ x.toString }}|{{ x.hasOwnProperty }}", { x: {} }), "|");
});

test("include cycles are detected", async () => {
	const cyc = { "a.md": "{% include 'b.md' %}", "b.md": "{% include 'a.md' %}" };
	const engine = new relay.TemplateEngine({ read: async (p) => cyc[p] ?? null });
	await assert.rejects(() => engine.load("a.md"), /cycle/);
});

test("include resolves vault root first, then relative to the template", async () => {
	const tree = { "Templates/main.md": "{% include 'part.md' %}|{% include 'shared.md' %}", "Templates/part.md": "rel", "shared.md": "root", "Templates/shared.md": "should-not-win" };
	const engine = new relay.TemplateEngine({ read: async (p) => tree[p] ?? null });
	const tpl = await engine.load("Templates/main.md");
	assert.equal(engine.render(tpl, {}), "rel|root");
});
