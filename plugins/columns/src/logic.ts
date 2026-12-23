export type GapSize = "small" | "medium" | "large";

export interface ColumnsSettings {
	stackWidth: number;
	gap: GapSize;
	showDivider: boolean;
	defaultRatio: string;
}

export const DEFAULT_SETTINGS: ColumnsSettings = {
	stackWidth: 600,
	gap: "medium",
	showDivider: true,
	defaultRatio: "",
};

export const MSG_EMPTY = "Add text between the dividers to fill the columns.";
export const MSG_BAD_RATIO = "Ratio needs one number per column. Using equal widths.";
export const MSG_TOO_MANY = "Columns supports up to three columns. Extra text is added to the third.";

export const MAX_COLUMNS = 3;

export interface ParsedBlock {
	ratio: number[] | null;
	columns: string[];
	notes: string[];
}

/** Parse a ratio such as "2:1" or "1:2:1". Returns null when invalid. */
export function parseRatioText(text: string): number[] | null {
	const trimmed = text.trim();
	if (trimmed === "") return null;
	const parts = trimmed.split(":").map((p) => p.trim());
	const nums: number[] = [];
	for (const part of parts) {
		if (!/^\d+(\.\d+)?$/.test(part)) return null;
		const n = Number(part);
		if (!isFinite(n) || n <= 0) return null;
		nums.push(n);
	}
	if (nums.length < 2 || nums.length > MAX_COLUMNS) return null;
	return nums;
}

/** True when a line is a column divider (three or more dashes, nothing else). */
export function isDividerLine(line: string): boolean {
	return /^\s*-{3,}\s*$/.test(line);
}

export function trimBlankLines(text: string): string {
	return text.replace(/^(\s*\n)+/, "").replace(/(\n\s*)+$/, "").replace(/\s+$/, "");
}

interface OpenFence {
	char: string;
	length: number;
}

/**
 * Update fence tracking for one line. An opening fence is three or more backticks or
 * tildes. A fence closes only on the same character, at least the same length, with
 * nothing else on the line. Returns the new state and whether the line is a fence line.
 */
function stepFence(line: string, open: OpenFence | null): { open: OpenFence | null; isFence: boolean } {
	const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
	if (!m) return { open, isFence: false };
	const marker = m[1];
	const rest = m[2];
	if (open === null) {
		if (marker.charAt(0) === "`" && rest.includes("`")) return { open, isFence: false };
		return { open: { char: marker.charAt(0), length: marker.length }, isFence: true };
	}
	if (marker.charAt(0) === open.char && marker.length >= open.length && rest.trim() === "") {
		return { open: null, isFence: true };
	}
	return { open, isFence: true };
}

/** Split block source into raw column texts, tracking fenced code so dividers inside fences are kept. */
export function splitColumns(body: string): string[] {
	const lines = body.split(/\r?\n/);
	const columns: string[][] = [[]];
	let open: OpenFence | null = null;
	for (const line of lines) {
		const step = stepFence(line, open);
		open = step.open;
		if (open === null && !step.isFence && isDividerLine(line)) {
			columns.push([]);
			continue;
		}
		columns[columns.length - 1].push(line);
	}
	return columns.map((c) => trimBlankLines(c.join("\n")));
}

/** Split text on blank lines, but never inside a fenced code block. */
export function splitParagraphs(text: string): string[] {
	const lines = text.split(/\r?\n/);
	const parts: string[][] = [[]];
	let open: OpenFence | null = null;
	for (const line of lines) {
		const step = stepFence(line, open);
		open = step.open;
		if (open === null && !step.isFence && line.trim() === "") {
			if (parts[parts.length - 1].length > 0) parts.push([]);
			continue;
		}
		parts[parts.length - 1].push(line);
	}
	return parts.map((p) => trimBlankLines(p.join("\n"))).filter((p) => p !== "");
}

/** Pick the ratio to use for a block, or null for equal widths. */
function chooseRatio(
	ratioText: string | null,
	defaultRatio: string,
	count: number,
	notes: string[],
): number[] | null {
	if (ratioText !== null) {
		const parsed = parseRatioText(ratioText);
		if (parsed !== null && parsed.length === count) return parsed;
		notes.push(MSG_BAD_RATIO);
		return null;
	}
	const fallback = parseRatioText(defaultRatio);
	if (fallback !== null && fallback.length === count) return fallback;
	return null;
}

/** Parse the full source of a `columns` block. */
export function parseBlock(source: string, defaultRatio: string): ParsedBlock {
	const notes: string[] = [];
	const lines = source.split(/\r?\n/);
	let ratioText: string | null = null;
	let start = 0;
	while (start < lines.length && lines[start].trim() === "") start++;
	if (start < lines.length) {
		const m = /^\s*ratio\s*:\s*(.*)$/i.exec(lines[start]);
		if (m) {
			ratioText = m[1];
			start++;
		}
	}
	let columns = splitColumns(lines.slice(start).join("\n"));

	if (columns.length > MAX_COLUMNS) {
		const head = columns.slice(0, MAX_COLUMNS - 1);
		const tail = columns.slice(MAX_COLUMNS - 1).filter((c) => c !== "");
		columns = [...head, tail.join("\n\n")];
		notes.push(MSG_TOO_MANY);
	}

	// A block without a divider is shown as one column and takes no ratio.
	const ratio =
		columns.length < 2 ? null : chooseRatio(ratioText, defaultRatio, columns.length, notes);

	return { ratio, columns, notes };
}

export function isEmptyBlock(columns: string[]): boolean {
	return columns.every((c) => c.trim() === "");
}

/** CSS grid template for a set of columns. */
export function gridTemplate(count: number, ratio: number[] | null): string {
	const n = Math.max(1, count);
	if (ratio !== null && ratio.length === n) {
		return ratio.map((r) => `minmax(0, ${r}fr)`).join(" ");
	}
	const parts: string[] = [];
	for (let i = 0; i < n; i++) parts.push("minmax(0, 1fr)");
	return parts.join(" ");
}

export function gapValue(gap: GapSize): string {
	switch (gap) {
		case "small":
			return "10px";
		case "large":
			return "32px";
		default:
			return "20px";
	}
}

export function clampStackWidth(value: number): number {
	if (!isFinite(value)) return DEFAULT_SETTINGS.stackWidth;
	return Math.min(900, Math.max(400, Math.round(value)));
}

export function normaliseGap(value: unknown): GapSize {
	return value === "small" || value === "large" || value === "medium" ? value : "medium";
}

/** Length of the longest run of backticks or tildes at the start of any line (leading spaces allowed). */
export function longestFenceRun(texts: string[]): number {
	let longest = 0;
	for (const text of texts) {
		for (const line of text.split(/\r?\n/)) {
			const m = /^\s*(`+|~+)/.exec(line);
			if (m && m[1].length > longest) longest = m[1].length;
		}
	}
	return longest;
}

/** Build the text of a new columns block. */
export function buildBlock(count: number, ratio: string, contents?: string[]): string {
	const n = Math.min(MAX_COLUMNS, Math.max(2, count));
	const fenceLength = Math.max(3, longestFenceRun(contents ?? []) + 1);
	const fence = "`".repeat(fenceLength);
	const out: string[] = [fence + "columns"];
	const trimmedRatio = ratio.trim();
	if (trimmedRatio !== "") {
		const parsed = parseRatioText(trimmedRatio);
		if (parsed !== null && parsed.length === n) out.push(`ratio: ${trimmedRatio}`);
	}
	for (let i = 0; i < n; i++) {
		if (i > 0) out.push("---");
		const text = contents && contents[i] !== undefined ? contents[i] : "";
		out.push(text);
	}
	out.push(fence);
	return out.join("\n");
}

/** Number of lines before the first column's text in a built block (fence and optional ratio line). */
export function firstColumnOffset(blockText: string): number {
	const second = blockText.split("\n")[1] ?? "";
	return /^ratio:/i.test(second) ? 2 : 1;
}

/** True when the text already contains a columns fence. */
export function containsColumnsFence(text: string): boolean {
	return /^\s*(`{3,}|~{3,})\s*columns\b/im.test(text);
}

/** Turn selected text into a block. Splits on divider lines, or on blank-line paragraphs as a fallback. */
export function convertSelection(selection: string, ratio: string): string {
	const trimmed = selection.replace(/^\s+|\s+$/g, "");
	let parts = splitColumns(trimmed);
	if (parts.length < 2) {
		parts = splitParagraphs(trimmed);
	}
	if (parts.length < 2) parts = [trimmed, ""];
	if (parts.length > MAX_COLUMNS) {
		const head = parts.slice(0, MAX_COLUMNS - 1);
		const tail = parts.slice(MAX_COLUMNS - 1).join("\n\n");
		parts = [...head, tail];
	}
	return buildBlock(parts.length, ratio, parts);
}

/** Add line breaks so a block sits on its own lines when the selection starts or ends mid-line. */
export function placeOnOwnLines(block: string, before: string, after: string): string {
	const lead = before === "" || before.endsWith("\n") ? "" : "\n";
	const trail = after === "" || after.startsWith("\n") || after.startsWith("\r\n") ? "" : "\n";
	return lead + block + trail;
}
