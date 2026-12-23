import { describe, expect, it } from "vitest";
import {
	DEFAULT_SETTINGS,
	buildTable,
	convertClipboard,
	escapeCell,
	hasFiles,
	isInsideCodeFence,
	isInsideInlineCode,
	isInsideTableContext,
	isNumeric,
	isTableLine,
	makeUndoRecord,
	numericColumns,
	parseTabular,
	planTableInsert,
	planUndo,
	sanitizeSettings,
} from "../src/logic";

const opts = { firstRowHeader: true, rightAlignNumbers: true };

/** Apply a table paste to a whole note and return the new note and undo record. */
function pasteTable(doc: string, start: number, end: number, clipboard: string) {
	const table = convertClipboard(clipboard, opts, "2rows2cols");
	if (table === null) throw new Error("clipboard did not convert");
	const plan = planTableInsert(doc, start, end, table);
	const after = doc.slice(0, plan.start) + plan.insert + doc.slice(plan.end);
	return { after, record: makeUndoRecord(plan, clipboard, "note.md") };
}

/** Apply an undo to a whole note. */
function undo(doc: string, record: ReturnType<typeof makeUndoRecord>): string {
	const plan = planUndo(doc, record);
	if (plan === null) throw new Error("undo not possible");
	return doc.slice(0, plan.start) + plan.text + doc.slice(plan.end);
}

/** What a plain paste leaves in the note. */
function plainPaste(doc: string, start: number, end: number, clipboard: string): string {
	return doc.slice(0, start) + clipboard + doc.slice(end);
}

describe("parseTabular", () => {
	it("splits rows and cells", () => {
		expect(parseTabular("a\tb\nc\td")).toEqual([
			["a", "b"],
			["c", "d"],
		]);
	});

	it("handles windows line endings", () => {
		expect(parseTabular("a\tb\r\nc\td\r\n")).toEqual([
			["a", "b"],
			["c", "d"],
		]);
	});

	it("ignores a trailing line break", () => {
		expect(parseTabular("a\tb\n")).toEqual([["a", "b"]]);
	});

	it("reads quoted cells with line breaks", () => {
		expect(parseTabular('"x\ny"\tz\n1\t2')).toEqual([
			["x\ny", "z"],
			["1", "2"],
		]);
	});

	it("reads doubled quotes inside a quoted cell", () => {
		expect(parseTabular('"say ""hi"""\tb')).toEqual([['say "hi"', "b"]]);
	});

	it("keeps empty cells", () => {
		expect(parseTabular("a\t\tc")).toEqual([["a", "", "c"]]);
	});

	it("keeps an unclosed leading quote as a literal character", () => {
		expect(parseTabular('"oops\tb\nc\td')).toEqual([
			['"oops', "b"],
			["c", "d"],
		]);
	});

	it("keeps a leading quote literal when the quote is not followed by a separator", () => {
		expect(parseTabular('"a"b\tc')).toEqual([['"a"b', "c"]]);
	});
});

describe("size checks", () => {
	it("does not treat a single line of text as tabular", () => {
		expect(convertClipboard("just a line", opts, "2cells")).toBeNull();
	});

	it("does not treat a multi-line single column with no tab as tabular", () => {
		expect(convertClipboard("one\ntwo\nthree", opts, "2cells")).toBeNull();
		expect(convertClipboard("one\ntwo\nthree", opts, "2rows")).toBeNull();
	});

	it("converts one row of two or more cells with 2 cells chosen", () => {
		expect(convertClipboard("a\tb", opts, "2cells")).toBe(
			["| a | b |", "| --- | --- |"].join("\n")
		);
		expect(convertClipboard("a\tb\tc", opts, "2cells")).not.toBeNull();
	});

	it("converts one column of two rows that carries a tab with 2 cells chosen", () => {
		const out = convertClipboard('"a\tb"\nc', opts, "2cells");
		expect(out).toBe(["| a b |", "| --- |", "| c |"].join("\n"));
	});

	it("never converts a single cell, even at the smallest setting", () => {
		expect(convertClipboard('"a\tb"', opts, "2cells")).toBeNull();
		expect(convertClipboard('"a\nb"', opts, "2cells")).toBeNull();
		expect(convertClipboard("hello", opts, "2cells")).toBeNull();
	});

	it("keeps 2 rows and 2 columns needing both at the default setting", () => {
		expect(DEFAULT_SETTINGS.minSize).toBe("2rows2cols");
		expect(convertClipboard("a\tb", opts, "2rows2cols")).toBeNull();
		expect(convertClipboard('"a\tb"\nc', opts, "2rows2cols")).toBeNull();
		expect(convertClipboard("a\tb\nc\td", opts, "2rows2cols")).not.toBeNull();
	});

	it("needs at least 2 rows with 2 rows chosen", () => {
		expect(convertClipboard("a\tb", opts, "2rows")).toBeNull();
		expect(convertClipboard("a\tb\nc\td", opts, "2rows")).not.toBeNull();
		expect(convertClipboard('"a\tb"\nc', opts, "2rows")).not.toBeNull();
	});

	it("treats 2 cells differently from 2 rows for a single row", () => {
		const oneRow = "a\tb";
		expect(convertClipboard(oneRow, opts, "2cells")).not.toBeNull();
		expect(convertClipboard(oneRow, opts, "2rows")).toBeNull();
	});
});

describe("cells", () => {
	it("escapes pipe characters", () => {
		expect(escapeCell("a|b")).toBe("a\\|b");
	});

	it("does not double escape an already escaped pipe", () => {
		expect(escapeCell("a\\|b")).toBe("a\\|b");
	});

	it("turns line breaks into spaces", () => {
		expect(escapeCell("one\ntwo\r\nthree")).toBe("one two three");
	});

	it("turns tabs inside a cell into spaces", () => {
		expect(escapeCell("a\tb")).toBe("a b");
		expect(escapeCell("a\tb")).not.toContain("\t");
	});

	it("recognises numbers", () => {
		expect(isNumeric("420.00")).toBe(true);
		expect(isNumeric("-3")).toBe(true);
		expect(isNumeric("1,234.50")).toBe(true);
		expect(isNumeric("12%")).toBe(true);
		expect(isNumeric(".5")).toBe(true);
		expect(isNumeric("1e5")).toBe(true);
		expect(isNumeric("(1,200)")).toBe(true);
		expect(isNumeric("12abc")).toBe(false);
		expect(isNumeric("")).toBe(false);
	});

	it("marks only all-number columns as numeric", () => {
		const body = [
			["x", "1", ""],
			["y", "2", ""],
		];
		expect(numericColumns(body, 3)).toEqual([false, true, false]);
	});

	it("allows blanks in a numeric column", () => {
		expect(numericColumns([["1"], [""], ["3"]], 1)).toEqual([true]);
	});
});

describe("buildTable", () => {
	it("builds a 3 by 3 table with header", () => {
		const grid = [
			["Item", "Qty", "Note"],
			["Tea", "2", "green"],
			["Milk", "10", "oat"],
		];
		expect(buildTable(grid, opts)).toBe(
			[
				"| Item | Qty | Note |",
				"| --- | ---: | --- |",
				"| Tea | 2 | green |",
				"| Milk | 10 | oat |",
			].join("\n")
		);
	});

	it("pads short rows", () => {
		const grid = [
			["a", "b", "c"],
			["1"],
		];
		expect(buildTable(grid, opts)).toBe(
			["| a | b | c |", "| ---: | --- | --- |", "| 1 |  |  |"].join("\n")
		);
	});

	it("escapes pipes inside the table", () => {
		const grid = [
			["a", "b"],
			["x|y", "z"],
		];
		expect(buildTable(grid, opts)).toContain("| x\\|y | z |");
	});

	it("leaves numbers left-aligned when the setting is off", () => {
		const grid = [
			["a", "b"],
			["1", "2"],
		];
		const out = buildTable(grid, { firstRowHeader: true, rightAlignNumbers: false });
		expect(out).toContain("| --- | --- |");
	});

	it("uses an empty header when the first row is not a header", () => {
		const grid = [
			["a", "1"],
			["b", "2"],
		];
		const out = buildTable(grid, { firstRowHeader: false, rightAlignNumbers: true });
		expect(out.split("\n")[0]).toBe("|  |  |");
		expect(out).toContain("| a | 1 |");
		expect(out).toContain("| --- | ---: |");
	});

	it("includes the first row in the numeric check when header is off", () => {
		const grid = [
			["x", "1"],
			["y", "2"],
		];
		const out = buildTable(grid, { firstRowHeader: false, rightAlignNumbers: true });
		expect(out.split("\n")[1]).toBe("| --- | ---: |");
	});

	it("never writes a raw tab into the table", () => {
		const grid = [
			["a\tb", "c"],
			["d", "e\tf"],
		];
		expect(buildTable(grid, opts)).not.toContain("\t");
	});
});

describe("convertClipboard", () => {
	it("returns null for a single cell", () => {
		expect(convertClipboard("hello", opts, "2cells")).toBeNull();
	});

	it("returns null when under the minimum size", () => {
		expect(convertClipboard("a\tb", opts, "2rows2cols")).toBeNull();
	});

	it("converts tabular text", () => {
		const out = convertClipboard("a\tb\n1\t2", opts, "2rows2cols");
		expect(out).toBe(["| a | b |", "| ---: | ---: |", "| 1 | 2 |"].join("\n"));
	});

	it("keeps a text column left-aligned next to a number column", () => {
		const out = convertClipboard("name\tqty\ntea\t2", opts, "2rows2cols");
		expect(out).toBe(["| name | qty |", "| --- | ---: |", "| tea | 2 |"].join("\n"));
	});

	it("still converts text that has an unclosed leading quote", () => {
		const out = convertClipboard('"oops\tb\nc\td', opts, "2rows2cols");
		expect(out).toBe(['| "oops | b |', "| --- | --- |", "| c | d |"].join("\n"));
	});
});

describe("clipboard files", () => {
	it("detects when files travel with the text", () => {
		expect(hasFiles(1)).toBe(true);
		expect(hasFiles(3)).toBe(true);
		expect(hasFiles(0)).toBe(false);
	});
});

describe("context checks", () => {
	it("detects table lines", () => {
		expect(isTableLine("| a | b |")).toBe(true);
		expect(isTableLine("  | a")).toBe(true);
		expect(isTableLine("plain")).toBe(false);
		expect(isTableLine("")).toBe(false);
	});

	it("treats table rows as table context", () => {
		const lines = ["| a | b |", "| --- | --- |", "| 1 | 2 |", ""];
		expect(isInsideTableContext(lines, 1)).toBe(true);
		expect(isInsideTableContext(lines, 2)).toBe(true);
		expect(isInsideTableContext(lines, 3)).toBe(false);
	});

	it("treats a blank line between two table rows as table context", () => {
		const lines = ["| a | b |", "", "| --- | --- |"];
		expect(isInsideTableContext(lines, 1)).toBe(true);
	});

	it("does not treat a blank line after a table as table context", () => {
		const lines = ["| a | b |", "| --- | --- |", "", "text"];
		expect(isInsideTableContext(lines, 2)).toBe(false);
	});

	it("detects code fences", () => {
		const lines = ["text", "```js", "code", "```", "after"];
		expect(isInsideCodeFence(lines, 0)).toBe(false);
		expect(isInsideCodeFence(lines, 2)).toBe(true);
		expect(isInsideCodeFence(lines, 4)).toBe(false);
	});

	it("counts the opening and closing fence lines as code", () => {
		const lines = ["text", "```js", "code", "```", "after"];
		expect(isInsideCodeFence(lines, 1)).toBe(true);
		expect(isInsideCodeFence(lines, 3)).toBe(true);
	});

	it("keeps a fence open until a closing fence at least as long", () => {
		const lines = ["````", "```", "inside", "````", "after"];
		expect(isInsideCodeFence(lines, 2)).toBe(true);
		expect(isInsideCodeFence(lines, 3)).toBe(true);
		expect(isInsideCodeFence(lines, 4)).toBe(false);
	});

	it("does not close a fence with a different character", () => {
		const lines = ["```", "~~~", "inside", "```", "after"];
		expect(isInsideCodeFence(lines, 2)).toBe(true);
		expect(isInsideCodeFence(lines, 4)).toBe(false);
	});

	it("ignores fences indented four spaces or more", () => {
		const lines = ["    ```", "plain"];
		expect(isInsideCodeFence(lines, 0)).toBe(false);
		expect(isInsideCodeFence(lines, 1)).toBe(false);
	});

	it("detects a position inside an inline code span", () => {
		const line = "use `code here` now";
		expect(isInsideInlineCode(line, 8)).toBe(true);
		expect(isInsideInlineCode(line, 2)).toBe(false);
		expect(isInsideInlineCode(line, line.length)).toBe(false);
	});

	it("ignores an unmatched backtick", () => {
		expect(isInsideInlineCode("a ` b c", 5)).toBe(false);
	});

	it("matches backtick runs of the same length", () => {
		const line = "x ``a`b`` y";
		expect(isInsideInlineCode(line, 6)).toBe(true);
		expect(isInsideInlineCode(line, 11)).toBe(false);
	});
});

describe("insert planning", () => {
	const clipboard = "a\tb\n1\t2";
	const table = "| a | b |\n| ---: | ---: |\n| 1 | 2 |";

	it("inserts at the start of an empty line without a prefix", () => {
		const plan = planTableInsert("intro\n\nend", 6, 6, table);
		expect(plan.insert).toBe(table + "\n");
	});

	it("adds a leading line break when pasting mid-line", () => {
		const plan = planTableInsert("see: here", 5, 5, table);
		expect(plan.insert).toBe("\n" + table + "\n");
	});

	it("writes the table into the note", () => {
		const { after } = pasteTable("intro\n\nend", 6, 6, clipboard);
		expect(after).toBe("intro\n" + table + "\n\nend");
	});
});

describe("undo restores the note as a plain paste would", () => {
	const clipboard = "a\tb\n1\t2";

	it("on an empty line", () => {
		const doc = "intro\n\nend";
		const { after, record } = pasteTable(doc, 6, 6, clipboard);
		expect(undo(after, record)).toBe(plainPaste(doc, 6, 6, clipboard));
	});

	it("in the middle of a line", () => {
		const doc = "see: here";
		const { after, record } = pasteTable(doc, 5, 5, clipboard);
		expect(undo(after, record)).toBe(plainPaste(doc, 5, 5, clipboard));
		expect(undo(after, record)).toBe("see: a\tb\n1\t2here");
	});

	it("at the end of a line with text before it", () => {
		const doc = "total:\nnext";
		const { after, record } = pasteTable(doc, 6, 6, clipboard);
		expect(undo(after, record)).toBe(plainPaste(doc, 6, 6, clipboard));
	});

	it("over a selection", () => {
		const doc = "keep OLD keep";
		const { after, record } = pasteTable(doc, 5, 8, clipboard);
		expect(undo(after, record)).toBe(plainPaste(doc, 5, 8, clipboard));
		expect(undo(after, record)).toBe("keep a\tb\n1\t2 keep");
	});

	it("over a selection that spans lines", () => {
		const doc = "one\ntwo\nthree";
		const { after, record } = pasteTable(doc, 2, 10, clipboard);
		expect(undo(after, record)).toBe(plainPaste(doc, 2, 10, clipboard));
	});

	it("at the start and the end of the note", () => {
		const doc = "body";
		const atStart = pasteTable(doc, 0, 0, clipboard);
		expect(undo(atStart.after, atStart.record)).toBe(plainPaste(doc, 0, 0, clipboard));
		const atEnd = pasteTable(doc, 4, 4, clipboard);
		expect(undo(atEnd.after, atEnd.record)).toBe(plainPaste(doc, 4, 4, clipboard));
	});

	it("when text was added above the table after the paste", () => {
		const doc = "see: here";
		const { after, record } = pasteTable(doc, 5, 5, clipboard);
		const edited = "NEW LINE\n" + after;
		expect(undo(edited, record)).toBe("NEW LINE\n" + plainPaste(doc, 5, 5, clipboard));
	});

	it("is not possible when the table is gone", () => {
		const { record } = pasteTable("see: here", 5, 5, clipboard);
		expect(planUndo("nothing here", record)).toBeNull();
	});

	it("keeps the path of the note it belongs to", () => {
		const { record } = pasteTable("see: here", 5, 5, clipboard);
		expect(record.path).toBe("note.md");
	});

	it("does not guess when the same table appears twice and the offset moved", () => {
		const { record } = pasteTable("see: here", 5, 5, clipboard);
		const twice = "X" + record.inserted + "Y" + record.inserted;
		expect(planUndo(twice, record)).toBeNull();
	});

	it("uses the recorded spot when the same table appears twice", () => {
		const record = {
			path: "note.md",
			start: 0,
			inserted: "T\n",
			restore: "plain",
		};
		const plan = planUndo("T\nmid\nT\n", record);
		expect(plan).toEqual({ start: 0, end: 2, text: "plain" });
	});
});

describe("sanitizeSettings", () => {
	it("returns defaults for missing data", () => {
		expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
	});

	it("drops invalid values and clamps the duration", () => {
		const out = sanitizeSettings({
			minSize: "huge",
			noticeSeconds: 99,
			convertOnPaste: "yes",
		});
		expect(out.minSize).toBe(DEFAULT_SETTINGS.minSize);
		expect(out.noticeSeconds).toBe(10);
		expect(out.convertOnPaste).toBe(true);
	});

	it("keeps valid stored values", () => {
		const out = sanitizeSettings({ minSize: "2rows", noticeSeconds: 3, convertOnPaste: false });
		expect(out.minSize).toBe("2rows");
		expect(out.noticeSeconds).toBe(3);
		expect(out.convertOnPaste).toBe(false);
	});
});
