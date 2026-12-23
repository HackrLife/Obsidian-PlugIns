import { describe, expect, it } from "vitest";
import {
	buildApplyEdits,
	buildConvertEdits,
	buildRemoveEdits,
	colourLabel,
	convertOldHighlights,
	countByColour,
	countWords,
	filterHighlights,
	findHighlights,
	findOldHighlights,
	highlightsToMarkdown,
	inlineCodeRanges,
	isPopoverKey,
	moveFocus,
	prefixLength,
	rangeTouchesCode,
	relocateHighlight,
	sanitizeFileName,
	sanitizeMeaning,
	splitSegments,
	uniqueNoteName,
	wordCountLabel,
	wrapText,
	Edit,
} from "../src/logic";

const meanings = { red: "", orange: "", yellow: "", green: "", blue: "", purple: "" };

function applyEdits(doc: string, edits: Edit[]): string {
	let out = doc;
	for (const e of [...edits].sort((a, b) => b.from - a.from)) {
		out = out.slice(0, e.from) + e.insert + out.slice(e.to);
	}
	return out;
}

describe("wrapText", () => {
	it("puts the colour emoji straight after the opening marks", () => {
		expect(wrapText("text", "green")).toBe("==\u{1F7E2}text==");
	});
});

describe("findHighlights", () => {
	it("finds coloured highlights and reads their colour and text", () => {
		const doc = "a ==\u{1F7E2}one== b ==\u{1F534}two==";
		const found = findHighlights(doc);
		expect(found.map((h) => h.colour)).toEqual(["green", "red"]);
		expect(found.map((h) => h.text)).toEqual(["one", "two"]);
	});

	it("treats a plain highlight as no colour", () => {
		const found = findHighlights("==plain==");
		expect(found).toHaveLength(1);
		expect(found[0].colour).toBe("none");
		expect(found[0].text).toBe("plain");
	});

	it("reports line numbers", () => {
		const found = findHighlights("x\n\n==\u{1F7E1}third==");
		expect(found[0].line).toBe(3);
	});

	it("ignores highlights inside fenced code and inline code", () => {
		const doc = "```\n==code==\n```\n`==inline==` ==real==";
		const found = findHighlights(doc);
		expect(found.map((h) => h.text)).toEqual(["real"]);
	});

	it("gives inner offsets that skip the emoji", () => {
		const doc = "==\u{1F535}blue==";
		const h = findHighlights(doc)[0];
		expect(doc.slice(h.innerFrom, h.innerTo)).toBe("blue");
	});

	it("pairs two adjacent highlights on one line correctly", () => {
		const found = findHighlights("==a== ==b== ==c==");
		expect(found.map((h) => h.text)).toEqual(["a", "b", "c"]);
	});

	it("allows a single equals sign inside a highlight", () => {
		const found = findHighlights("==a=b== and ==x=y=z==");
		expect(found.map((h) => h.text)).toEqual(["a=b", "x=y=z"]);
	});

	it("skips a highlight that holds only a colour emoji", () => {
		expect(findHighlights("==\u{1F7E2}== text")).toEqual([]);
	});
});

describe("inlineCodeRanges", () => {
	it("finds a single-backtick span", () => {
		expect(inlineCodeRanges("a `b` c")).toEqual([[2, 5]]);
	});

	it("finds a double-backtick span that contains a single backtick", () => {
		const line = "x ``a`b`` y";
		expect(inlineCodeRanges(line)).toEqual([[2, 9]]);
	});

	it("treats an unmatched backtick as plain text", () => {
		expect(inlineCodeRanges("a ` b")).toEqual([]);
	});

	it("finds two separate spans", () => {
		expect(inlineCodeRanges("`a` and `b`")).toHaveLength(2);
	});
});

describe("buildApplyEdits", () => {
	it("wraps only the selected text", () => {
		const doc = "keep this and that";
		const from = doc.indexOf("this");
		const edits = buildApplyEdits(doc, from, from + 4, "green");
		expect(applyEdits(doc, edits)).toBe("keep ==\u{1F7E2}this== and that");
	});

	it("replaces the colour of an existing highlight", () => {
		const doc = "a ==\u{1F534}word== b";
		const from = doc.indexOf("word");
		const edits = buildApplyEdits(doc, from, from + 4, "blue");
		expect(applyEdits(doc, edits)).toBe("a ==\u{1F535}word== b");
	});

	it("colours a plain highlight without nesting marks", () => {
		const doc = "a ==word== b";
		const from = doc.indexOf("word");
		const edits = buildApplyEdits(doc, from, from + 4, "purple");
		expect(applyEdits(doc, edits)).toBe("a ==\u{1F7E3}word== b");
	});

	it("gives each blank-line separated paragraph its own highlight", () => {
		const doc = "one two\n\nthree four";
		const edits = buildApplyEdits(doc, 0, doc.length, "yellow");
		expect(applyEdits(doc, edits)).toBe("==\u{1F7E1}one two==\n\n==\u{1F7E1}three four==");
	});

	it("keeps marks valid across the lines of one paragraph", () => {
		const doc = "line one\nline two";
		const edits = buildApplyEdits(doc, 0, doc.length, "red");
		const out = applyEdits(doc, edits);
		expect(out).toBe("==\u{1F534}line one==\n==\u{1F534}line two==");
		expect(findHighlights(out)).toHaveLength(2);
	});

	it("does not nest when a selection covers an existing highlight", () => {
		const doc = "a ==\u{1F534}mid== z";
		const edits = buildApplyEdits(doc, 0, doc.length, "green");
		expect(applyEdits(doc, edits)).toBe("==\u{1F7E2}a mid z==");
	});

	it("keeps list markers outside the highlight", () => {
		const doc = "- first item\n- second item";
		const edits = buildApplyEdits(doc, 0, doc.length, "blue");
		expect(applyEdits(doc, edits)).toBe(
			"- ==\u{1F535}first item==\n- ==\u{1F535}second item==",
		);
	});

	it("keeps quote markers outside the highlight", () => {
		const doc = "> quoted words";
		const edits = buildApplyEdits(doc, 0, doc.length, "orange");
		expect(applyEdits(doc, edits)).toBe("> ==\u{1F7E0}quoted words==");
	});

	it("covers every paragraph when the selection starts inside an existing highlight", () => {
		const doc = "==\u{1F534}one two==\n\nthree four";
		const from = doc.indexOf("two");
		const edits = buildApplyEdits(doc, from, doc.length, "green");
		const out = applyEdits(doc, edits);
		expect(findHighlights(out).map((h) => h.colour)).toEqual(["green", "green"]);
		expect(out).toContain("three four==");
	});
});

describe("buildRemoveEdits", () => {
	it("removes the marks and keeps the words", () => {
		const doc = "a ==\u{1F7E2}word== b";
		const from = doc.indexOf("word");
		const edits = buildRemoveEdits(doc, from, from + 4);
		expect(applyEdits(doc, edits)).toBe("a word b");
	});

	it("removes a highlight at a cursor with no selection", () => {
		const doc = "a ==\u{1F7E2}word== b";
		const at = doc.indexOf("word") + 1;
		expect(applyEdits(doc, buildRemoveEdits(doc, at, at))).toBe("a word b");
	});

	it("returns nothing when no highlight is touched", () => {
		expect(buildRemoveEdits("plain text", 0, 5)).toEqual([]);
	});
});

describe("rangeTouchesCode", () => {
	it("detects a range inside a code fence", () => {
		const doc = "text\n```\ncode here\n```\nafter";
		const from = doc.indexOf("code here");
		expect(rangeTouchesCode(doc, from, from + 4)).toBe(true);
	});

	it("detects a range overlapping inline code", () => {
		const doc = "use `foo` here";
		const from = doc.indexOf("foo");
		expect(rangeTouchesCode(doc, from, from + 3)).toBe(true);
	});

	it("is false for ordinary text", () => {
		const doc = "use `foo` here";
		expect(rangeTouchesCode(doc, 0, 3)).toBe(false);
	});
});

describe("counts and filters", () => {
	const doc = "==\u{1F534}a== ==\u{1F534}b== ==\u{1F7E2}c== ==d==";
	const found = findHighlights(doc);

	it("counts highlights by colour", () => {
		const counts = countByColour(found);
		expect(counts.red).toBe(2);
		expect(counts.green).toBe(1);
		expect(counts.none).toBe(1);
		expect(counts.blue).toBe(0);
	});

	it("filters by colour and keeps order", () => {
		expect(filterHighlights(found, "red").map((h) => h.text)).toEqual(["a", "b"]);
		expect(filterHighlights(found, "all")).toHaveLength(4);
		expect(filterHighlights(found, "none").map((h) => h.text)).toEqual(["d"]);
	});
});

describe("markdown output", () => {
	it("groups by colour label and uses meanings", () => {
		const found = findHighlights("==\u{1F7E2}sow== ==\u{1F534}ask==");
		const md = highlightsToMarkdown(found, { ...meanings, green: "Sowing" });
		expect(md).toBe("## Red\n- ask\n\n## Sowing\n- sow\n");
	});

	it("puts uncoloured highlights under No colour and adds a title", () => {
		const md = highlightsToMarkdown(findHighlights("==plain=="), meanings, "Log");
		expect(md).toBe("# Log\n\n## No colour\n- plain\n");
	});
});

describe("colourLabel", () => {
	it("falls back to the colour name when no meaning is set", () => {
		expect(colourLabel("blue", meanings)).toBe("Blue");
		expect(colourLabel("blue", { ...meanings, blue: "Lower bed" })).toBe("Lower bed");
		expect(colourLabel("none", meanings)).toBe("No colour");
	});
});

describe("old highlights", () => {
	const doc = 'x <mark class="hl-green">sow</mark> y <mark class="hl-red">ask</mark> z';

	it("finds old mark tags", () => {
		expect(findOldHighlights(doc)).toHaveLength(2);
	});

	it("converts them and leaves other text alone", () => {
		const result = convertOldHighlights(doc);
		expect(result.count).toBe(2);
		expect(result.text).toBe("x ==\u{1F7E2}sow== y ==\u{1F534}ask== z");
	});

	it("reports nothing when there are none", () => {
		expect(convertOldHighlights("nothing here")).toEqual({ text: "nothing here", count: 0 });
	});

	it("ignores mark tags without an hl- class", () => {
		expect(findOldHighlights('<mark class="other">a</mark>')).toHaveLength(0);
	});

	it("does not count old marks inside code blocks or inline code", () => {
		const text =
			'```\n<mark class="hl-red">no</mark>\n```\n`<mark class="hl-red">no</mark>` <mark class="hl-blue">yes</mark>';
		const found = findOldHighlights(text);
		expect(found).toHaveLength(1);
		expect(found[0].text).toBe("yes");
		expect(convertOldHighlights(text).count).toBe(1);
	});

	it("builds one small edit per old highlight so other text is untouched", () => {
		const edits = buildConvertEdits(doc);
		expect(edits).toHaveLength(2);
		expect(doc.slice(edits[0].from, edits[0].to)).toBe('<mark class="hl-green">sow</mark>');
		expect(applyEdits(doc, edits)).toBe("x ==\u{1F7E2}sow== y ==\u{1F534}ask== z");
	});

	it("turns an unknown hl- colour into a plain highlight", () => {
		const result = convertOldHighlights('<mark class="hl-pink">a</mark>');
		expect(result.text).toBe("==a==");
	});
});

describe("relocateHighlight", () => {
	it("finds the highlight again after text before it changed", () => {
		const before = "x ==\u{1F7E2}sow== y";
		const previous = findHighlights(before)[0];
		const after = "extra words x ==\u{1F7E2}sow== y";
		const found = relocateHighlight(after, previous);
		expect(found).toBeDefined();
		expect(after.slice(found!.innerFrom, found!.innerTo)).toBe("sow");
	});

	it("returns nothing when the highlight is gone", () => {
		const previous = findHighlights("==\u{1F7E2}sow==")[0];
		expect(relocateHighlight("sow", previous)).toBeUndefined();
	});

	it("picks the nearest of several matches", () => {
		const doc = "==\u{1F7E2}a== mid ==\u{1F7E2}a==";
		const all = findHighlights(doc);
		const found = relocateHighlight(doc, all[1]);
		expect(found!.from).toBe(all[1].from);
	});
});

describe("prefixLength", () => {
	it("measures list, task and quote markers", () => {
		expect(prefixLength("- item")).toBe(2);
		expect(prefixLength("12. item")).toBe(4);
		expect(prefixLength("- [ ] task")).toBe(6);
		expect(prefixLength("> quote")).toBe(2);
		expect(prefixLength("plain")).toBe(0);
	});
});

describe("helpers", () => {
	it("moves focus with wrap-around", () => {
		expect(moveFocus(5, 1, 6)).toBe(0);
		expect(moveFocus(0, -1, 6)).toBe(5);
		expect(moveFocus(2, 1, 6)).toBe(3);
	});

	it("counts words", () => {
		expect(countWords("  one two  three ")).toBe(3);
		expect(countWords("")).toBe(0);
	});

	it("words the status bar text for one and many words", () => {
		expect(wordCountLabel("one")).toBe("1 word selected");
		expect(wordCountLabel("one two three nine")).toBe("4 words selected");
		expect(wordCountLabel("")).toBe("0 words selected");
	});

	it("trims meanings to 24 characters on one line", () => {
		expect(sanitizeMeaning("a".repeat(40))).toHaveLength(24);
		expect(sanitizeMeaning("a\nb")).toBe("a b");
	});

	it("never reuses an existing note name", () => {
		const taken = new Set(["Log highlights", "Log highlights 2"]);
		expect(uniqueNoteName("Log highlights", (n) => taken.has(n))).toBe("Log highlights 3");
		expect(uniqueNoteName("Other", (n) => taken.has(n))).toBe("Other");
	});

	it("cleans file names", () => {
		expect(sanitizeFileName("a/b:c")).toBe("a b c");
	});

	it("splits a selection into paragraph segments with offsets", () => {
		const segs = splitSegments("ab\n\ncd", 10);
		expect(segs).toEqual([
			{ from: 10, to: 12, text: "ab" },
			{ from: 14, to: 16, text: "cd" },
		]);
	});

	it("keeps consecutive lines in one paragraph as one segment", () => {
		const segs = splitSegments("ab\ncd", 0);
		expect(segs).toEqual([{ from: 0, to: 5, text: "ab\ncd" }]);
	});

	it("recognises the keys the popover handles", () => {
		expect(isPopoverKey("3")).toBe(true);
		expect(isPopoverKey("0")).toBe(true);
		expect(isPopoverKey("Escape")).toBe(true);
		expect(isPopoverKey("ArrowLeft")).toBe(true);
		expect(isPopoverKey("7")).toBe(false);
		expect(isPopoverKey("a")).toBe(false);
	});
});
