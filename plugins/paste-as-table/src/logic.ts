export type MinSize = "2cells" | "2rows" | "2rows2cols";

export interface PasteAsTableSettings {
	convertOnPaste: boolean;
	firstRowHeader: boolean;
	rightAlignNumbers: boolean;
	noticeSeconds: number;
	minSize: MinSize;
}

export const DEFAULT_SETTINGS: PasteAsTableSettings = {
	convertOnPaste: true,
	firstRowHeader: true,
	rightAlignNumbers: true,
	noticeSeconds: 5,
	minSize: "2rows2cols",
};

export interface TableOptions {
	firstRowHeader: boolean;
	rightAlignNumbers: boolean;
}

const MIN_SIZES: MinSize[] = ["2cells", "2rows", "2rows2cols"];

export function isMinSize(value: unknown): value is MinSize {
	return typeof value === "string" && (MIN_SIZES as string[]).includes(value);
}

/** Merge stored data into defaults, dropping any value that is invalid. */
export function sanitizeSettings(data: unknown): PasteAsTableSettings {
	const out: PasteAsTableSettings = { ...DEFAULT_SETTINGS };
	if (typeof data !== "object" || data === null) return out;
	const d = data as Record<string, unknown>;
	if (typeof d.convertOnPaste === "boolean") out.convertOnPaste = d.convertOnPaste;
	if (typeof d.firstRowHeader === "boolean") out.firstRowHeader = d.firstRowHeader;
	if (typeof d.rightAlignNumbers === "boolean") out.rightAlignNumbers = d.rightAlignNumbers;
	if (typeof d.noticeSeconds === "number" && Number.isFinite(d.noticeSeconds)) {
		out.noticeSeconds = Math.min(10, Math.max(2, Math.round(d.noticeSeconds)));
	}
	if (isMinSize(d.minSize)) out.minSize = d.minSize;
	return out;
}

/**
 * Split clipboard text into a grid of cells. Spreadsheet apps copy rows
 * separated by line breaks and cells separated by tabs. Cells that contain
 * line breaks or tabs are wrapped in double quotes, with inner quotes doubled.
 *
 * A quote at the start of a cell opens a quoted cell only when a closing
 * quote exists later in the text. Otherwise the quote is kept as a literal
 * character, so malformed input never swallows the rest of the clipboard.
 */
export function parseTabular(text: string): string[][] {
	const src = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let inQuotes = false;
	let atCellStart = true;
	let i = 0;

	while (i < src.length) {
		const ch = src[i];
		if (inQuotes) {
			if (ch === '"') {
				if (src[i + 1] === '"') {
					cell += '"';
					i += 2;
					continue;
				}
				inQuotes = false;
				i++;
				continue;
			}
			cell += ch;
			i++;
			continue;
		}
		if (ch === '"' && atCellStart && hasClosingQuote(src, i + 1)) {
			inQuotes = true;
			atCellStart = false;
			i++;
			continue;
		}
		if (ch === "\t") {
			row.push(cell);
			cell = "";
			atCellStart = true;
			i++;
			continue;
		}
		if (ch === "\n") {
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
			atCellStart = true;
			i++;
			continue;
		}
		cell += ch;
		atCellStart = false;
		i++;
	}

	// Final row: skip it when the text ended with a line break.
	if (cell !== "" || row.length > 0) {
		row.push(cell);
		rows.push(row);
	}
	return rows;
}

/**
 * True when a quoted cell that opened just before `from` is properly closed:
 * a single quote (not part of a doubled pair) that is followed by a tab, a
 * line break or the end of the text.
 */
function hasClosingQuote(src: string, from: number): boolean {
	let i = from;
	while (i < src.length) {
		if (src[i] === '"') {
			if (src[i + 1] === '"') {
				i += 2;
				continue;
			}
			const next = src[i + 1];
			return next === undefined || next === "\t" || next === "\n";
		}
		i++;
	}
	return false;
}

function gridSize(grid: string[][]): { rows: number; cols: number } {
	let cols = 0;
	for (const r of grid) {
		if (r.length > cols) cols = r.length;
	}
	return { rows: grid.length, cols };
}

/** True when the clipboard text contains at least one tab separator. */
function looksTabular(text: string): boolean {
	return text.includes("\t");
}

/**
 * Decide whether a grid is big enough to become a table.
 *
 * Text with no tab never reaches this check (see looksTabular), so a single
 * line with no tab and a single cell are always pasted as plain text. A grid
 * that holds only one cell is also always plain text, whatever the setting.
 *
 * The setting then decides the rest:
 * - "2cells": at least 2 cells in total. One row of two or more cells
 *   converts, and so does one column of two or more rows.
 * - "2rows": at least 2 rows.
 * - "2rows2cols": at least 2 rows and at least 2 columns.
 */
function meetsMinimum(grid: string[][], minSize: MinSize): boolean {
	const { rows, cols } = gridSize(grid);
	// Never convert a single cell.
	if (rows * cols < 2) return false;
	switch (minSize) {
		case "2cells":
			return true;
		case "2rows":
			return rows >= 2;
		case "2rows2cols":
			return rows >= 2 && cols >= 2;
	}
}

export function escapeCell(value: string): string {
	return value
		.replace(/\r\n|\r|\n|\t/g, " ")
		.replace(/\\\|/g, "|")
		.replace(/\|/g, "\\|")
		.trim();
}

export function isNumeric(value: string): boolean {
	const v = value.trim();
	if (v === "") return false;
	return (
		/^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?([eE][-+]?\d+)?%?$/.test(v) ||
		/^[-+]?\.\d+%?$/.test(v) ||
		/^\([-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?\)$/.test(v)
	);
}

/** A column counts as numeric when every non-empty body cell is a number. */
export function numericColumns(
	body: string[][],
	cols: number
): boolean[] {
	const result: boolean[] = [];
	for (let c = 0; c < cols; c++) {
		let seen = false;
		let all = true;
		for (const r of body) {
			const v = (r[c] ?? "").trim();
			if (v === "") continue;
			seen = true;
			if (!isNumeric(v)) {
				all = false;
				break;
			}
		}
		result.push(seen && all);
	}
	return result;
}

export function buildTable(grid: string[][], opts: TableOptions): string {
	const { cols } = gridSize(grid);
	if (grid.length === 0 || cols === 0) return "";

	const padded = grid.map((r) => {
		const cells = r.map(escapeCell);
		while (cells.length < cols) cells.push("");
		return cells;
	});

	let header: string[];
	let body: string[][];
	if (opts.firstRowHeader) {
		header = padded[0];
		body = padded.slice(1);
	} else {
		header = new Array<string>(cols).fill("");
		body = padded;
	}

	const numeric = opts.rightAlignNumbers
		? numericColumns(body, cols)
		: new Array<boolean>(cols).fill(false);

	const line = (cells: string[]): string => "| " + cells.join(" | ") + " |";
	const divider =
		"| " + numeric.map((n) => (n ? "---:" : "---")).join(" | ") + " |";

	const lines = [line(header), divider, ...body.map(line)];
	return lines.join("\n");
}

/** Convert clipboard text. Returns null when it should be pasted as plain text. */
export function convertClipboard(
	text: string,
	opts: TableOptions,
	minSize: MinSize
): string | null {
	if (!looksTabular(text)) return null;
	const grid = parseTabular(text);
	if (!meetsMinimum(grid, minSize)) return null;
	const table = buildTable(grid, opts);
	return table === "" ? null : table;
}

/** True when the line is a Markdown table row. */
export function isTableLine(line: string): boolean {
	const t = line.trim();
	return t.startsWith("|") && t.length > 1;
}

/**
 * True when the given line index is inside a fenced code block, including the
 * opening and the closing fence lines themselves. A fence closes only with the
 * same character, at least as long as the opener, and with nothing after it.
 * Fences indented by four or more spaces are ignored. An unterminated fence
 * runs to the end of the document, as in Markdown.
 */
export function isInsideCodeFence(lines: string[], lineIndex: number): boolean {
	let open: { char: string; len: number } | null = null;
	for (let i = 0; i <= lineIndex && i < lines.length; i++) {
		const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(lines[i]);
		if (!m) continue;
		const marker = m[2];
		const rest = m[3];
		if (open === null) {
			if (marker[0] === "`" && rest.includes("`")) continue;
			open = { char: marker[0], len: marker.length };
			if (i === lineIndex) return true;
		} else if (
			open.char === marker[0] &&
			marker.length >= open.len &&
			rest.trim() === ""
		) {
			open = null;
			if (i === lineIndex) return true;
		}
	}
	return open !== null;
}

/**
 * True when the character offset `ch` on the given line sits inside an
 * inline code span (text between matching backtick runs on the same line).
 */
export function isInsideInlineCode(line: string, ch: number): boolean {
	let i = 0;
	while (i < line.length) {
		if (line[i] !== "`") {
			i++;
			continue;
		}
		let runEnd = i;
		while (runEnd < line.length && line[runEnd] === "`") runEnd++;
		const runLen = runEnd - i;
		let j = runEnd;
		let close = -1;
		while (j < line.length) {
			if (line[j] !== "`") {
				j++;
				continue;
			}
			let k = j;
			while (k < line.length && line[k] === "`") k++;
			if (k - j === runLen) {
				close = j;
				break;
			}
			j = k;
		}
		if (close === -1) {
			i = runEnd;
			continue;
		}
		if (ch > i && ch <= close) return true;
		i = close + runLen;
	}
	return false;
}

/**
 * True when pasting at the given line should be left as plain text because it
 * lands in an existing table. That is the case when the line itself is a
 * table row, and also when the line is blank but sits directly between two
 * table rows (for example between a header row and its divider).
 */
export function isInsideTableContext(lines: string[], lineIndex: number): boolean {
	if (isTableLine(lines[lineIndex] ?? "")) return true;
	const current = lines[lineIndex] ?? "";
	if (current.trim() !== "") return false;
	return (
		lineIndex > 0 &&
		lineIndex < lines.length - 1 &&
		isTableLine(lines[lineIndex - 1] ?? "") &&
		isTableLine(lines[lineIndex + 1] ?? "")
	);
}

/**
 * True when the clipboard carries files (for example an image) alongside
 * text. In that case the paste is left to the editor.
 */
export function hasFiles(fileCount: number): boolean {
	return fileCount > 0;
}

/** A plan for replacing a range of the document with text. */
export interface InsertPlan {
	/** Offset where the replaced range starts. */
	start: number;
	/** Offset where the replaced range ends. */
	end: number;
	/** Text written in place of the range. */
	insert: string;
}

/**
 * Plan the insertion of a table over the range [start, end) of the document.
 * A table needs to begin on its own line, so a line break is added in front
 * when the text before the range on that line is not blank, and one is added
 * after so following text starts on a new line.
 */
export function planTableInsert(
	doc: string,
	start: number,
	end: number,
	table: string
): InsertPlan {
	const lineStart = doc.lastIndexOf("\n", start - 1) + 1;
	const before = doc.slice(lineStart, start);
	const prefix = before.trim() === "" ? "" : "\n";
	return { start, end, insert: prefix + table + "\n" };
}

/**
 * Record kept so a table paste can be reversed exactly. It holds what the
 * table paste wrote and what a plain paste would have written in the same
 * place, so undo leaves the note as a plain paste would have. It also holds
 * the path of the note, so undo never touches a different note.
 */
export interface UndoRecord {
	/** Path of the note the table was pasted into. */
	path: string;
	/** Offset where the table text begins. */
	start: number;
	/** Text the table paste wrote. */
	inserted: string;
	/** Text a plain paste would have written in the same range. */
	restore: string;
}

/**
 * Build the undo record for a table paste. The range [start, end) of the note
 * before the paste is replaced by the table text; a plain paste would have
 * replaced the same range with the clipboard text.
 */
export function makeUndoRecord(
	plan: InsertPlan,
	clipboardText: string,
	path = ""
): UndoRecord {
	return { path, start: plan.start, inserted: plan.insert, restore: clipboardText };
}

/**
 * Locate the inserted text in the current document. Returns its start offset,
 * or -1 when it cannot be found or cannot be told apart from another copy.
 * The recorded offset is trusted when the text is still there. Otherwise the
 * text must appear exactly once, so a second identical table is never
 * mistaken for the first.
 */
function findInserted(doc: string, record: UndoRecord): number {
	if (doc.startsWith(record.inserted, record.start)) return record.start;
	const first = doc.indexOf(record.inserted);
	if (first === -1) return -1;
	const second = doc.indexOf(record.inserted, first + 1);
	return second === -1 ? first : -1;
}

/** Offsets to replace and the text to write when undoing a table paste. */
export function planUndo(
	doc: string,
	record: UndoRecord
): { start: number; end: number; text: string } | null {
	const at = findInserted(doc, record);
	if (at === -1) return null;
	return { start: at, end: at + record.inserted.length, text: record.restore };
}
