import { describe, it, expect } from "vitest";
import {
	buildBlock,
	buildTree,
	clampLevels,
	emptyMessage,
	extractHeadings,
	filterHeadings,
	parseOptions,
	sanitiseSettings,
	stripMarkup,
	TocDefaults,
} from "../src/logic";

const TICK = String.fromCharCode(96);
const FENCE = TICK + TICK + TICK;
const LONG_FENCE = TICK + TICK + TICK + TICK;

const defaults: TocDefaults = {
	minLevel: 2,
	maxLevel: 4,
	title: "",
	numbered: false,
	collapse: false,
};

describe("extractHeadings", () => {
	it("finds headings with level, text and line", () => {
		const h = extractHeadings("# One\n\ntext\n## Two\n### Three");
		expect(h).toEqual([
			{ level: 1, text: "One", line: 0 },
			{ level: 2, text: "Two", line: 3 },
			{ level: 3, text: "Three", line: 4 },
		]);
	});

	it("ignores # lines inside fenced code blocks", () => {
		const text = ["## Real", FENCE, "# not a heading", FENCE, "## Also real"].join("\n");
		const h = extractHeadings(text);
		expect(h.map((x) => x.text)).toEqual(["Real", "Also real"]);
	});

	it("ignores # lines inside tilde fences", () => {
		const h = extractHeadings("~~~\n## nope\n~~~\n## yes");
		expect(h.map((x) => x.text)).toEqual(["yes"]);
	});

	it("ignores the toc block itself", () => {
		const text = [FENCE + "toc", "minLevel: 2", FENCE, "## Head"].join("\n");
		const h = extractHeadings(text);
		expect(h).toHaveLength(1);
	});

	it("skips front matter", () => {
		const h = extractHeadings("---\n# comment\n---\n## Head");
		expect(h.map((x) => x.text)).toEqual(["Head"]);
	});

	it("requires a space after the hashes", () => {
		expect(extractHeadings("#nospace")).toEqual([]);
	});

	it("removes closing hashes", () => {
		expect(extractHeadings("## Title ##")[0].text).toBe("Title");
	});

	it("keeps duplicate headings as separate entries in order", () => {
		const h = extractHeadings("## Same\ntext\n## Same");
		expect(h).toHaveLength(2);
		expect(h[0].line).toBe(0);
		expect(h[1].line).toBe(2);
	});

	it("handles Windows line endings", () => {
		const h = extractHeadings("## A\r\n## B\r\n");
		expect(h.map((x) => x.text)).toEqual(["A", "B"]);
	});

	it("keeps a four-backtick fence open past a three-backtick line", () => {
		const text = [LONG_FENCE, FENCE, "## inside", FENCE, LONG_FENCE, "## outside"].join("\n");
		const h = extractHeadings(text);
		expect(h.map((x) => x.text)).toEqual(["outside"]);
	});

	it("does not close a fence on a line that has trailing text", () => {
		const text = [FENCE, "## inside", FENCE + "js", "## still inside", FENCE, "## outside"].join("\n");
		const h = extractHeadings(text);
		expect(h.map((x) => x.text)).toEqual(["outside"]);
	});

	it("handles an indented fence", () => {
		const text = ["  " + FENCE, "## inside", "  " + FENCE, "## outside"].join("\n");
		const h = extractHeadings(text);
		expect(h.map((x) => x.text)).toEqual(["outside"]);
	});

	it("does not mix tilde and backtick fences", () => {
		const text = ["~~~", FENCE, "## inside", "~~~", "## outside"].join("\n");
		const h = extractHeadings(text);
		expect(h.map((x) => x.text)).toEqual(["outside"]);
	});

	it("keeps underscores inside words in a heading", () => {
		const h = extractHeadings("## Set my_var_name");
		expect(h[0].text).toBe("Set my_var_name");
	});
});

describe("stripMarkup", () => {
	it("turns links into plain text", () => {
		expect(stripMarkup("See [the site](https://x.y) now")).toBe("See the site now");
	});

	it("handles wikilinks and aliases", () => {
		expect(stripMarkup("[[Note]]")).toBe("Note");
		expect(stripMarkup("[[Note|shown]]")).toBe("shown");
	});

	it("removes bold, italic and code markers", () => {
		const input = "**Bold** and *it* and " + TICK + "code" + TICK;
		expect(stripMarkup(input)).toBe("Bold and it and code");
	});

	it("removes highlight and strikethrough", () => {
		expect(stripMarkup("==hi== ~~gone~~")).toBe("hi gone");
	});

	it("keeps underscores inside a word", () => {
		expect(stripMarkup("Set my_var_name")).toBe("Set my_var_name");
	});

	it("keeps snake_case_name as it is", () => {
		expect(stripMarkup("snake_case_name")).toBe("snake_case_name");
	});

	it("keeps text inside inline code as it is", () => {
		const input = "Call " + TICK + "__init__" + TICK + " first";
		expect(stripMarkup(input)).toBe("Call __init__ first");
	});

	it("keeps asterisks between digits", () => {
		expect(stripMarkup("2*3*4")).toBe("2*3*4");
	});

	it("removes a single asterisk pair around a word", () => {
		expect(stripMarkup("*word*")).toBe("word");
	});

	it("removes a single underscore pair around a word", () => {
		expect(stripMarkup("_word_")).toBe("word");
	});

	it("removes emphasis at word edges inside a longer heading", () => {
		expect(stripMarkup("A _word_ and *another* here")).toBe("A word and another here");
	});

	it("keeps emphasis markers inside inline code next to real emphasis", () => {
		const input = "*see* " + TICK + "*raw*" + TICK;
		expect(stripMarkup(input)).toBe("see *raw*");
	});

	it("keeps double underscores inside a word", () => {
		expect(stripMarkup("my__var__name")).toBe("my__var__name");
	});

	it("removes two bold parts next to each other", () => {
		expect(stripMarkup("**a** **b**")).toBe("a b");
	});

	it("removes two underscore italic parts next to each other", () => {
		expect(stripMarkup("_a_ _b_")).toBe("a b");
	});

	it("removes two asterisk italic parts next to each other", () => {
		expect(stripMarkup("*a* *b*")).toBe("a b");
	});

	it("removes two double underscore bold parts next to each other", () => {
		expect(stripMarkup("__a__ __b__")).toBe("a b");
	});
});

describe("parseOptions", () => {
	it("uses defaults for an empty block", () => {
		const r = parseOptions("", defaults);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.options.minLevel).toBe(2);
			expect(r.options.maxLevel).toBe(4);
		}
	});

	it("block options override defaults", () => {
		const r = parseOptions("minLevel: 1\nmaxLevel: 3\ntitle: Contents", defaults);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.options.minLevel).toBe(1);
			expect(r.options.maxLevel).toBe(3);
			expect(r.options.title).toBe("Contents");
		}
	});

	it("names an unknown option and the accepted ones", () => {
		const r = parseOptions("colour: red", defaults);
		expect(r.ok).toBe(false);
		if (!r.ok) {
			expect(r.error).toContain("colour");
			expect(r.error).toContain("minLevel");
		}
	});

	it("rejects an invalid level with the accepted values", () => {
		const r = parseOptions("minLevel: 9", defaults);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toContain("1 to 6");
	});

	it("rejects minimum above maximum", () => {
		const r = parseOptions("minLevel: 4\nmaxLevel: 2", defaults);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("Minimum level must not be higher than maximum.");
	});

	it("rejects a line without a colon", () => {
		expect(parseOptions("oops", defaults).ok).toBe(false);
	});

	it("parses boolean options", () => {
		const r = parseOptions("numbered: true\ncollapse: false", defaults);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.options.numbered).toBe(true);
			expect(r.options.collapse).toBe(false);
		}
	});

	it("rejects an invalid boolean and lists only true and false", () => {
		const r = parseOptions("numbered: maybe", defaults);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toContain("true, false");
	});

	it("rejects yes and on, which are not accepted values", () => {
		expect(parseOptions("collapse: yes", defaults).ok).toBe(false);
		expect(parseOptions("collapse: on", defaults).ok).toBe(false);
	});

	it("keeps colons inside the title", () => {
		const r = parseOptions("title: Part 1: Intro", defaults);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.options.title).toBe("Part 1: Intro");
	});
});

describe("filterHeadings and emptyMessage", () => {
	const all = extractHeadings("# A\n## B\n### C\n#### D\n##### E");

	it("keeps only headings in range", () => {
		expect(filterHeadings(all, 2, 4).map((h) => h.text)).toEqual(["B", "C", "D"]);
	});

	it("returns nothing when no heading is in range", () => {
		expect(filterHeadings(all, 6, 6)).toEqual([]);
	});

	it("formats the empty message", () => {
		expect(emptyMessage(2, 4)).toBe("No headings between levels 2 and 4.");
	});
});

describe("buildTree", () => {
	it("nests headings by level", () => {
		const tree = buildTree(extractHeadings("## A\n### A1\n### A2\n## B"));
		expect(tree).toHaveLength(2);
		expect(tree[0].children.map((c) => c.heading.text)).toEqual(["A1", "A2"]);
		expect(tree[1].children).toHaveLength(0);
	});

	it("handles a first heading deeper than later ones", () => {
		const tree = buildTree(extractHeadings("### Deep\n## Shallow"));
		expect(tree).toHaveLength(2);
	});

	it("handles skipped levels", () => {
		const tree = buildTree(extractHeadings("## A\n#### A1"));
		expect(tree[0].children[0].heading.text).toBe("A1");
	});
});

describe("buildBlock and clampLevels", () => {
	it("builds the default block", () => {
		const expected = [FENCE + "toc", "minLevel: 2", "maxLevel: 4", FENCE].join("\n") + "\n";
		expect(buildBlock(defaults)).toBe(expected);
	});

	it("adds a title when given", () => {
		const expected =
			[FENCE + "toc", "title: Contents", "minLevel: 2", "maxLevel: 4", FENCE].join("\n") + "\n";
		expect(buildBlock(defaults, "Contents")).toBe(expected);
	});

	it("raises max when min is moved above it", () => {
		expect(clampLevels(5, 3, "min")).toEqual({ min: 5, max: 5 });
	});

	it("lowers min when max is moved below it", () => {
		expect(clampLevels(4, 2, "max")).toEqual({ min: 2, max: 2 });
	});

	it("leaves valid levels alone", () => {
		expect(clampLevels(2, 4, "min")).toEqual({ min: 2, max: 4 });
	});
});

describe("sanitiseSettings", () => {
	it("returns defaults for missing data", () => {
		expect(sanitiseSettings(null, defaults)).toEqual(defaults);
		expect(sanitiseSettings(undefined, defaults)).toEqual(defaults);
	});

	it("keeps valid stored values", () => {
		const r = sanitiseSettings(
			{ minLevel: 1, maxLevel: 3, title: "Hi", numbered: true, collapse: true },
			defaults
		);
		expect(r).toEqual({ minLevel: 1, maxLevel: 3, title: "Hi", numbered: true, collapse: true });
	});

	it("replaces out-of-range and non-integer levels", () => {
		const r = sanitiseSettings({ minLevel: 9, maxLevel: NaN }, defaults);
		expect(r.minLevel).toBe(2);
		expect(r.maxLevel).toBe(4);
		const r2 = sanitiseSettings({ minLevel: 2.5, maxLevel: "3" }, defaults);
		expect(r2.minLevel).toBe(2);
		expect(r2.maxLevel).toBe(4);
	});

	it("replaces wrongly typed fields", () => {
		const r = sanitiseSettings({ title: 5, numbered: "yes", collapse: 1 }, defaults);
		expect(r.title).toBe("");
		expect(r.numbered).toBe(false);
		expect(r.collapse).toBe(false);
	});

	it("fixes minimum above maximum", () => {
		const r = sanitiseSettings({ minLevel: 5, maxLevel: 2 }, defaults);
		expect(r.minLevel).toBeLessThanOrEqual(r.maxLevel);
	});
});
