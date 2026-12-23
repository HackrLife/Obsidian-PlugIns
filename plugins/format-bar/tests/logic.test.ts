import { describe, expect, it } from "vitest";
import {
	DEFAULT_ORDER,
	buildLink,
	buildTable,
	clearFormatting,
	countFitting,
	defaultButtons,
	isFencedBlock,
	moveItem,
	normalizeButtons,
	parseLine,
	removeHeading,
	toggleCodeBlock,
	toggleLinePrefix,
	toggleWrap,
} from "../src/logic";

describe("toggleWrap", () => {
	it("wraps a selection in bold", () => {
		const r = toggleWrap("word", "**", "**");
		expect(r.text).toBe("**word**");
		expect(r.from).toBe(2);
		expect(r.to).toBe(6);
	});

	it("removes bold from an already formatted selection", () => {
		const r = toggleWrap("**word**", "**", "**");
		expect(r.text).toBe("word");
	});

	it("inserts empty markers with the cursor between them", () => {
		const r = toggleWrap("", "==", "==");
		expect(r.text).toBe("====");
		expect(r.from).toBe(2);
		expect(r.to).toBe(2);
	});

	it("applies to each line of a multi-line selection", () => {
		const r = toggleWrap("one\ntwo", "~~", "~~");
		expect(r.text).toBe("~~one~~\n~~two~~");
	});

	it("removes from every line when all are wrapped", () => {
		const r = toggleWrap("~~one~~\n~~two~~", "~~", "~~");
		expect(r.text).toBe("one\ntwo");
	});

	it("leaves blank lines alone in a multi-line selection", () => {
		const r = toggleWrap("a\n\nb", "`", "`");
		expect(r.text).toBe("`a`\n\n`b`");
	});

	it("applies inline code to each line, never fencing the lines", () => {
		const r = toggleWrap("one\ntwo", "`", "`");
		expect(r.text).toBe("`one`\n`two`");
	});

	it("does not treat bold as italic", () => {
		const r = toggleWrap("**word**", "*", "*");
		expect(r.text).toBe("***word***");
	});

	it("removes italic markers", () => {
		const r = toggleWrap("*word*", "*", "*");
		expect(r.text).toBe("word");
	});

	it("removes italic from bold italic text", () => {
		const r = toggleWrap("***word***", "*", "*");
		expect(r.text).toBe("**word**");
	});

	it("removes italic around text that contains bold", () => {
		const r = toggleWrap("*a **b** c*", "*", "*");
		expect(r.text).toBe("a **b** c");
	});

	it("removes underscore italic", () => {
		const r = toggleWrap("_word_", "*", "*");
		expect(r.text).toBe("word");
	});

	it("removes underscore bold", () => {
		const r = toggleWrap("__word__", "**", "**");
		expect(r.text).toBe("word");
	});

	it("does not treat two separate italic spans as one wrapped span", () => {
		const r = toggleWrap("*a* b *c*", "*", "*");
		expect(r.text).not.toBe("a* b *c");
		expect(r.text.startsWith("*")).toBe(true);
		expect(r.text.endsWith("*")).toBe(true);
	});

	it("does not treat two separate bold spans as one wrapped span", () => {
		const r = toggleWrap("**a** and **b**", "**", "**");
		expect(r.text).not.toBe("a** and **b");
	});

	it("keeps surrounding whitespace outside the markers", () => {
		const r = toggleWrap(" word ", "**", "**");
		expect(r.text).toBe(" **word** ");
		expect(r.text.slice(r.from, r.to)).toBe("word");
	});

	it("leaves a whitespace-only selection unchanged", () => {
		const r = toggleWrap("   ", "**", "**");
		expect(r.text).toBe("   ");
	});

	it("unwraps formatted text that has surrounding whitespace", () => {
		const r = toggleWrap(" **word** ", "**", "**");
		expect(r.text).toBe(" word ");
	});

	it("wraps a bare pair of markers as plain text", () => {
		const r = toggleWrap("****", "**", "**");
		expect(r.text.startsWith("**")).toBe(true);
		expect(r.text.endsWith("**")).toBe(true);
		expect(r.text.length).toBe(8);
	});

	it("leaves already wrapped lines alone when others are not", () => {
		const r = toggleWrap("**a**\nb", "**", "**");
		expect(r.text).toBe("**a**\n**b**");
	});

	it("keeps a bullet outside the markers on one line", () => {
		const r = toggleWrap("- item", "**", "**");
		expect(r.text).toBe("- **item**");
	});

	it("keeps list, task, quote and heading prefixes outside the markers", () => {
		const r = toggleWrap("- one\n1. two\n- [ ] three\n> four\n## five", "**", "**");
		expect(r.text).toBe(
			"- **one**\n1. **two**\n- [ ] **three**\n> **four**\n## **five**",
		);
	});

	it("removes markers from list lines without touching the prefix", () => {
		const r = toggleWrap("- **one**\n- **two**", "**", "**");
		expect(r.text).toBe("- one\n- two");
	});

	it("keeps indentation outside the markers", () => {
		const r = toggleWrap("  - item", "~~", "~~");
		expect(r.text).toBe("  - ~~item~~");
	});
});

describe("toggleLinePrefix", () => {
	it("adds a bullet to plain lines", () => {
		expect(toggleLinePrefix(["a", "b"], "bullet")).toEqual(["- a", "- b"]);
	});

	it("removes a bullet when every line has one", () => {
		expect(toggleLinePrefix(["- a", "- b"], "bullet")).toEqual(["a", "b"]);
	});

	it("numbers lines in order", () => {
		expect(toggleLinePrefix(["a", "b", "c"], "numbered")).toEqual([
			"1. a",
			"2. b",
			"3. c",
		]);
	});

	it("switches a bullet to a task", () => {
		expect(toggleLinePrefix(["- a"], "task")).toEqual(["- [ ] a"]);
	});

	it("sets and replaces heading levels", () => {
		expect(toggleLinePrefix(["Title"], "heading", 2)).toEqual(["## Title"]);
		expect(toggleLinePrefix(["# Title"], "heading", 3)).toEqual(["### Title"]);
	});

	it("removes a heading at the same level", () => {
		expect(toggleLinePrefix(["## Title"], "heading", 2)).toEqual(["Title"]);
	});

	it("sets a heading across lines with mixed levels", () => {
		expect(toggleLinePrefix(["# a", "## b", "c"], "heading", 2)).toEqual([
			"## a",
			"## b",
			"## c",
		]);
	});

	it("toggles a quote and keeps indentation", () => {
		expect(toggleLinePrefix(["  text"], "quote")).toEqual(["  > text"]);
		expect(toggleLinePrefix(["> text"], "quote")).toEqual(["text"]);
	});

	it("skips blank lines", () => {
		expect(toggleLinePrefix(["a", "", "b"], "bullet")).toEqual([
			"- a",
			"",
			"- b",
		]);
	});
});

describe("removeHeading", () => {
	it("removes a heading at any level and leaves other lines alone", () => {
		expect(removeHeading(["### Title", "plain", "- item"])).toEqual([
			"Title",
			"plain",
			"- item",
		]);
	});
});

describe("parseLine", () => {
	it("detects task, bullet, numbered, quote and heading", () => {
		expect(parseLine("- [x] done").kind).toBe("task");
		expect(parseLine("* item").kind).toBe("bullet");
		expect(parseLine("3. item").kind).toBe("numbered");
		expect(parseLine("> note").kind).toBe("quote");
		expect(parseLine("### Head").level).toBe(3);
		expect(parseLine("plain").kind).toBe("none");
	});
});

describe("clearFormatting", () => {
	it("removes inline markers", () => {
		expect(clearFormatting("**a** *b* ~~c~~ ==d== `e`")).toBe("a b c d e");
	});

	it("removes line prefixes", () => {
		expect(clearFormatting("## Title\n- item")).toBe("Title\nitem");
	});

	it("leaves plain text unchanged", () => {
		expect(clearFormatting("plain text")).toBe("plain text");
	});

	it("does not strip spaced asterisks used as multiplication", () => {
		expect(clearFormatting("2 * 3 * 4")).toBe("2 * 3 * 4");
	});

	it("keeps underscores inside words", () => {
		expect(clearFormatting("snake_case_name")).toBe("snake_case_name");
	});

	it("keeps underscores in file names", () => {
		expect(clearFormatting("open my_file_name.md now")).toBe(
			"open my_file_name.md now",
		);
		expect(clearFormatting("see __init__.py")).toBe("see __init__.py");
	});

	it("removes underscore italic around a whole word", () => {
		expect(clearFormatting("an _emphasised_ word")).toBe("an emphasised word");
	});

	it("leaves fenced code lines unchanged", () => {
		const text = "```\n- keep **this**\n```";
		expect(clearFormatting(text)).toBe(text);
	});

	it("leaves the contents of inline code unformatted", () => {
		expect(clearFormatting("`a * b * c`")).toBe("a * b * c");
	});
});

describe("buildLink", () => {
	it("creates an empty link with the cursor in the label", () => {
		const r = buildLink("");
		expect(r.text).toBe("[](url)");
		expect(r.from).toBe(1);
	});

	it("uses selected text as the label and selects the url", () => {
		const r = buildLink("site");
		expect(r.text).toBe("[site](url)");
		expect(r.text.slice(r.from, r.to)).toBe("url");
	});

	it("uses a selected address as the target", () => {
		const r = buildLink("https://example.com");
		expect(r.text).toBe("[](https://example.com)");
		expect(r.from).toBe(1);
	});
});

describe("fenced code", () => {
	it("detects a fenced block", () => {
		expect(isFencedBlock("```\na\nb\n```")).toBe(true);
		expect(isFencedBlock("a\nb")).toBe(false);
	});

	it("removes an existing fence", () => {
		expect(toggleCodeBlock("```\na\nb\n```").text).toBe("a\nb");
	});

	it("leaves unfenced text unchanged", () => {
		expect(toggleCodeBlock("a\nb").text).toBe("a\nb");
	});
});

describe("buttons", () => {
	it("starts with every button on in the default order", () => {
		const b = defaultButtons();
		expect(b.map((x) => x.id)).toEqual(DEFAULT_ORDER);
		expect(b.every((x) => x.enabled)).toBe(true);
	});

	it("drops unknown and duplicate saved entries and adds missing ones", () => {
		const out = normalizeButtons([
			{ id: "italic", enabled: false },
			{ id: "italic", enabled: true },
			{ id: "nope", enabled: true },
		]);
		expect(out[0]).toEqual({ id: "italic", enabled: false });
		expect(out.length).toBe(DEFAULT_ORDER.length);
		expect(out.filter((x) => x.id === "italic").length).toBe(1);
	});

	it("falls back to defaults for invalid data", () => {
		expect(normalizeButtons(null)).toEqual(defaultButtons());
	});

	it("returns a fresh list each time", () => {
		expect(defaultButtons()).not.toBe(defaultButtons());
	});

	it("moves items without changing the original", () => {
		const list = [1, 2, 3];
		expect(moveItem(list, 0, 2)).toEqual([2, 3, 1]);
		expect(list).toEqual([1, 2, 3]);
		expect(moveItem(list, 5, 0)).toEqual([1, 2, 3]);
	});
});

describe("buildTable and layout", () => {
	it("builds a table with a header and divider", () => {
		const t = buildTable(2, 2).split("\n");
		expect(t.length).toBe(4);
		expect(t[0]).toBe("| Column 1 | Column 2 |");
		expect(t[1]).toBe("| --- | --- |");
	});

	it("counts how many buttons fit", () => {
		expect(countFitting([30, 30, 30], 100, 36)).toBe(3);
		expect(countFitting([30, 30, 30, 30], 100, 36)).toBe(2);
		expect(countFitting([30, 30], 10, 36)).toBe(0);
	});
});
