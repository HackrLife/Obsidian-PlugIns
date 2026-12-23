import { describe, expect, it } from "vitest";
import {
	MSG_BAD_RATIO,
	MSG_TOO_MANY,
	buildBlock,
	clampStackWidth,
	containsColumnsFence,
	convertSelection,
	firstColumnOffset,
	gapValue,
	gridTemplate,
	isDividerLine,
	isEmptyBlock,
	longestFenceRun,
	normaliseGap,
	parseBlock,
	parseRatioText,
	placeOnOwnLines,
	splitColumns,
	splitParagraphs,
} from "../src/logic";

describe("parseRatioText", () => {
	it("parses two parts", () => {
		expect(parseRatioText("2:1")).toEqual([2, 1]);
	});
	it("parses three parts with spaces", () => {
		expect(parseRatioText(" 1 : 2 : 1 ")).toEqual([1, 2, 1]);
	});
	it("rejects empty text", () => {
		expect(parseRatioText("")).toBeNull();
	});
	it("rejects a single number", () => {
		expect(parseRatioText("3")).toBeNull();
	});
	it("rejects non numeric parts and zero", () => {
		expect(parseRatioText("a:b")).toBeNull();
		expect(parseRatioText("0:1")).toBeNull();
	});
	it("rejects more than three parts", () => {
		expect(parseRatioText("1:1:1:1")).toBeNull();
	});
});

describe("dividers and splitting", () => {
	it("detects divider lines", () => {
		expect(isDividerLine("---")).toBe(true);
		expect(isDividerLine("-----  ")).toBe(true);
		expect(isDividerLine("--")).toBe(false);
		expect(isDividerLine("- item")).toBe(false);
	});
	it("splits on dividers", () => {
		expect(splitColumns("one\n---\ntwo")).toEqual(["one", "two"]);
	});
	it("keeps dividers inside code fences", () => {
		const cols = splitColumns("a\n```\n---\n```\n---\nb");
		expect(cols).toHaveLength(2);
		expect(cols[0]).toContain("---");
	});
	it("trims blank lines around columns", () => {
		expect(splitColumns("\n\none\n\n---\n\ntwo\n\n")).toEqual(["one", "two"]);
	});
	it("does not close a long fence on a shorter one", () => {
		const cols = splitColumns("a\n````\n```\n---\n```\n````\n---\nb");
		expect(cols).toHaveLength(2);
		expect(cols[0]).toContain("---");
	});
	it("does not close a backtick fence on a tilde fence", () => {
		const cols = splitColumns("```\n~~~\n---\n~~~\n```\n---\nb");
		expect(cols).toHaveLength(2);
		expect(cols[0]).toContain("---");
	});
	it("closes a fence on a longer fence of the same character", () => {
		const cols = splitColumns("```\ncode\n`````\n---\nb");
		expect(cols).toEqual(["```\ncode\n`````", "b"]);
	});
	it("does not close a fence on a line with trailing text", () => {
		const cols = splitColumns("```\n``` js\n---\n```\n---\nb");
		expect(cols).toHaveLength(2);
		expect(cols[0]).toContain("---");
	});
});

describe("splitParagraphs", () => {
	it("splits on blank lines", () => {
		expect(splitParagraphs("a\n\nb\n\n\nc")).toEqual(["a", "b", "c"]);
	});
	it("does not split inside a fenced code block", () => {
		const parts = splitParagraphs("intro\n\n```js\nline one\n\nline two\n```\n\nafter");
		expect(parts).toEqual(["intro", "```js\nline one\n\nline two\n```", "after"]);
	});
	it("does not split inside a long fence containing a shorter one", () => {
		const parts = splitParagraphs("````\n```\n\n```\n````\n\nnext");
		expect(parts).toHaveLength(2);
		expect(parts[0]).toBe("````\n```\n\n```\n````");
	});
});

describe("parseBlock", () => {
	it("reads a valid ratio", () => {
		const p = parseBlock("ratio: 2:1\nleft\n---\nright", "");
		expect(p.ratio).toEqual([2, 1]);
		expect(p.columns).toEqual(["left", "right"]);
		expect(p.notes).toEqual([]);
	});
	it("reads a ratio after leading blank lines", () => {
		const p = parseBlock("\n\nratio: 1:2\nleft\n---\nright", "");
		expect(p.ratio).toEqual([1, 2]);
		expect(p.columns).toEqual(["left", "right"]);
	});
	it("does not treat a later ratio line as a ratio", () => {
		const p = parseBlock("left\nratio: 2:1\n---\nright", "");
		expect(p.ratio).toBeNull();
		expect(p.columns[0]).toContain("ratio: 2:1");
	});
	it("flags a ratio with the wrong number of parts", () => {
		const p = parseBlock("ratio: 1:2:3\nleft\n---\nright", "");
		expect(p.ratio).toBeNull();
		expect(p.notes).toContain(MSG_BAD_RATIO);
	});
	it("flags an unparseable ratio", () => {
		const p = parseBlock("ratio: wide\nleft\n---\nright", "");
		expect(p.ratio).toBeNull();
		expect(p.notes).toContain(MSG_BAD_RATIO);
	});
	it("merges extra columns into the third", () => {
		const p = parseBlock("a\n---\nb\n---\nc\n---\nd", "");
		expect(p.columns).toHaveLength(3);
		expect(p.columns[2]).toBe("c\n\nd");
		expect(p.notes).toContain(MSG_TOO_MANY);
	});
	it("applies a three part ratio to merged columns", () => {
		const p = parseBlock("ratio: 1:2:1\na\n---\nb\n---\nc\n---\nd", "");
		expect(p.ratio).toEqual([1, 2, 1]);
		expect(p.notes).toEqual([MSG_TOO_MANY]);
	});
	it("flags a two part ratio against merged columns", () => {
		const p = parseBlock("ratio: 2:1\na\n---\nb\n---\nc\n---\nd", "");
		expect(p.ratio).toBeNull();
		expect(p.notes).toContain(MSG_BAD_RATIO);
		expect(p.notes).toContain(MSG_TOO_MANY);
	});
	it("uses the default ratio when the count matches", () => {
		const p = parseBlock("a\n---\nb", "3:1");
		expect(p.ratio).toEqual([3, 1]);
	});
	it("ignores a default ratio for a different count quietly", () => {
		const p = parseBlock("a\n---\nb\n---\nc", "3:1");
		expect(p.ratio).toBeNull();
		expect(p.notes).toEqual([]);
	});
	it("ignores an invalid default ratio quietly", () => {
		const p = parseBlock("a\n---\nb", "abc");
		expect(p.ratio).toBeNull();
		expect(p.notes).toEqual([]);
	});
	it("handles a block with no divider as one column", () => {
		const p = parseBlock("ratio: 2:1\nonly text", "");
		expect(p.columns).toEqual(["only text"]);
		expect(p.ratio).toBeNull();
		expect(gridTemplate(p.columns.length, p.ratio)).toBe("minmax(0, 1fr)");
	});
});

describe("empty blocks", () => {
	it("detects an empty block", () => {
		expect(isEmptyBlock(parseBlock("---", "").columns)).toBe(true);
		expect(isEmptyBlock(parseBlock("", "").columns)).toBe(true);
	});
	it("detects a filled block", () => {
		expect(isEmptyBlock(parseBlock("a\n---\n", "").columns)).toBe(false);
	});
});

describe("layout helpers", () => {
	it("builds equal templates", () => {
		expect(gridTemplate(2, null)).toBe("minmax(0, 1fr) minmax(0, 1fr)");
	});
	it("builds ratio templates", () => {
		expect(gridTemplate(2, [2, 1])).toBe("minmax(0, 2fr) minmax(0, 1fr)");
	});
	it("maps gaps", () => {
		expect(gapValue("small")).toBe("10px");
		expect(gapValue("medium")).toBe("20px");
		expect(gapValue("large")).toBe("32px");
	});
	it("clamps the stack width", () => {
		expect(clampStackWidth(100)).toBe(400);
		expect(clampStackWidth(2000)).toBe(900);
		expect(clampStackWidth(600)).toBe(600);
		expect(clampStackWidth(Number.NaN)).toBe(600);
	});
	it("normalises gap values", () => {
		expect(normaliseGap("huge")).toBe("medium");
		expect(normaliseGap("large")).toBe("large");
	});
});

describe("building blocks", () => {
	it("builds a two column block", () => {
		expect(buildBlock(2, "")).toBe("```columns\n\n---\n\n```");
	});
	it("adds a matching ratio line", () => {
		expect(buildBlock(2, "2:1").split("\n")[1]).toBe("ratio: 2:1");
	});
	it("skips a ratio that does not match the count", () => {
		expect(buildBlock(3, "2:1")).not.toContain("ratio:");
	});
	it("builds three columns", () => {
		const text = buildBlock(3, "");
		expect(text.split("\n").filter((l) => l === "---")).toHaveLength(2);
	});
	it("finds the first column line", () => {
		expect(firstColumnOffset(buildBlock(2, ""))).toBe(1);
		expect(firstColumnOffset(buildBlock(2, "2:1"))).toBe(2);
	});
	it("uses a longer fence when contents hold a three backtick fence", () => {
		const text = buildBlock(2, "", ["```js\ncode\n```", "b"]);
		expect(text.startsWith("````columns\n")).toBe(true);
		expect(text.endsWith("\n````")).toBe(true);
	});
	it("uses a fence one longer than the longest run", () => {
		const text = buildBlock(2, "", ["`````\nx\n`````", "b"]);
		expect(text.startsWith("``````columns\n")).toBe(true);
	});
	it("keeps three backticks when contents have no fences", () => {
		expect(buildBlock(2, "", ["a", "b"]).startsWith("```columns\n")).toBe(true);
	});
	it("measures the longest fence run at line starts only", () => {
		expect(longestFenceRun(["use ```` inline\nplain"])).toBe(0);
		expect(longestFenceRun(["  ````\nx"])).toBe(4);
	});
});

describe("convertSelection", () => {
	it("splits paragraphs into columns", () => {
		const out = convertSelection("first\n\nsecond", "");
		expect(out).toBe("```columns\nfirst\n---\nsecond\n```");
	});
	it("respects existing dividers", () => {
		const out = convertSelection("a\n---\nb\n---\nc", "");
		expect(out.split("\n").filter((l) => l === "---")).toHaveLength(2);
	});
	it("handles a single paragraph", () => {
		const out = convertSelection("only", "");
		expect(out).toBe("```columns\nonly\n---\n\n```");
	});
	it("limits to three columns", () => {
		const out = convertSelection("a\n\nb\n\nc\n\nd", "");
		expect(out.split("\n").filter((l) => l === "---")).toHaveLength(2);
	});
	it("detects a selection that already holds a columns block", () => {
		expect(containsColumnsFence("```columns\na\n---\nb\n```")).toBe(true);
		expect(containsColumnsFence("```js\ncode\n```")).toBe(false);
		expect(containsColumnsFence("plain text")).toBe(false);
	});
	it("wraps a selection with a code fence in a longer fence", () => {
		const out = convertSelection("text\n\n```js\ncode\n```", "");
		expect(out).toBe("````columns\ntext\n---\n```js\ncode\n```\n````");
	});
	it("does not split a code fence on its blank lines", () => {
		const out = convertSelection("```js\na\n\nb\n```", "");
		expect(out).toBe("````columns\n```js\na\n\nb\n```\n---\n\n````");
	});
});

describe("placeOnOwnLines", () => {
	it("adds nothing when the selection spans whole lines", () => {
		expect(placeOnOwnLines("B", "", "")).toBe("B");
		expect(placeOnOwnLines("B", "", "\nnext")).toBe("B");
	});
	it("adds a break before when the selection starts mid-line", () => {
		expect(placeOnOwnLines("B", "intro ", "")).toBe("\nB");
	});
	it("adds a break after when the selection ends mid-line", () => {
		expect(placeOnOwnLines("B", "", " tail")).toBe("B\n");
	});
	it("adds both breaks when the selection is inside a line", () => {
		expect(placeOnOwnLines("B", "x ", " y")).toBe("\nB\n");
	});
});
