type ColourId = "red" | "orange" | "yellow" | "green" | "blue" | "purple";

interface ColourDef {
	id: ColourId;
	name: string;
	emoji: string;
}

export const COLOURS: ColourDef[] = [
	{ id: "red", name: "Red", emoji: "\u{1F534}" },
	{ id: "orange", name: "Orange", emoji: "\u{1F7E0}" },
	{ id: "yellow", name: "Yellow", emoji: "\u{1F7E1}" },
	{ id: "green", name: "Green", emoji: "\u{1F7E2}" },
	{ id: "blue", name: "Blue", emoji: "\u{1F535}" },
	{ id: "purple", name: "Purple", emoji: "\u{1F7E3}" },
];

export type { ColourId };

export type ColourKey = ColourId | "none";

export interface Highlight {
	/** Offset of the opening marks. */
	from: number;
	/** Offset just after the closing marks. */
	to: number;
	/** Offset where the inner text (after any colour emoji) starts. */
	innerFrom: number;
	/** Offset where the inner text ends. */
	innerTo: number;
	colour: ColourKey;
	text: string;
	line: number;
}

export function colourById(id: ColourId): ColourDef {
	const found = COLOURS.find((c) => c.id === id);
	return found ? found : COLOURS[2];
}

function colourByEmoji(emoji: string): ColourDef | undefined {
	return COLOURS.find((c) => c.emoji === emoji);
}

export function isColourId(value: string): value is ColourId {
	return COLOURS.some((c) => c.id === value);
}

export function colourLabel(key: ColourKey, meanings: Record<ColourId, string>): string {
	if (key === "none") return "No colour";
	const meaning = (meanings[key] ?? "").trim();
	return meaning.length > 0 ? meaning : colourById(key).name;
}

export function sanitizeMeaning(value: string): string {
	return value.replace(/[\r\n]+/g, " ").slice(0, 24);
}

/** Lines that begin or end a fenced code block. */
function fenceMarker(line: string): string | null {
	const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
	return m ? m[1][0] : null;
}

/** Returns, for each line, whether it is inside a fenced code block (fences included). */
function codeLineFlags(text: string): boolean[] {
	const lines = text.split("\n");
	const flags: boolean[] = [];
	let open: string | null = null;
	for (const line of lines) {
		const marker = fenceMarker(line);
		if (open === null) {
			if (marker !== null) {
				open = marker;
				flags.push(true);
			} else {
				flags.push(false);
			}
		} else {
			flags.push(true);
			if (marker === open) open = null;
		}
	}
	return flags;
}

/**
 * Ranges of inline code spans in one line, as [start, end) pairs.
 * A span opens with a run of backticks and closes with a run of the same length.
 * An opening run with no matching close is plain text.
 */
export function inlineCodeRanges(line: string): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	let i = 0;
	while (i < line.length) {
		if (line[i] !== "`") {
			i += 1;
			continue;
		}
		let runEnd = i;
		while (runEnd < line.length && line[runEnd] === "`") runEnd += 1;
		const runLength = runEnd - i;
		let search = runEnd;
		let closeAt = -1;
		while (search < line.length) {
			if (line[search] !== "`") {
				search += 1;
				continue;
			}
			let closeEnd = search;
			while (closeEnd < line.length && line[closeEnd] === "`") closeEnd += 1;
			if (closeEnd - search === runLength) {
				closeAt = closeEnd;
				break;
			}
			search = closeEnd;
		}
		if (closeAt === -1) {
			i = runEnd;
		} else {
			ranges.push([i, closeAt]);
			i = closeAt;
		}
	}
	return ranges;
}

function inRanges(pos: number, ranges: Array<[number, number]>): boolean {
	return ranges.some(([a, b]) => pos >= a && pos < b);
}

const EMOJI_LIST = COLOURS.map((c) => c.emoji);

function parseInner(inner: string): { colour: ColourKey; text: string; emojiLength: number } {
	for (const e of EMOJI_LIST) {
		if (inner.startsWith(e)) {
			const def = colourByEmoji(e);
			if (def) {
				return { colour: def.id, text: inner.slice(e.length), emojiLength: e.length };
			}
		}
	}
	return { colour: "none", text: inner, emojiLength: 0 };
}

/** Matches one highlight on a line: two equals signs, text without a double equals, two equals signs. */
const HIGHLIGHT_PATTERN = "==(?!=)((?:(?!==)[^\\n])+?)==(?!=)";

/** Finds every ==highlight== in the text, skipping fenced code and inline code. */
export function findHighlights(text: string): Highlight[] {
	const result: Highlight[] = [];
	const flags = codeLineFlags(text);
	const lines = text.split("\n");
	let offset = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (!flags[i]) {
			const code = inlineCodeRanges(line);
			const re = new RegExp(HIGHLIGHT_PATTERN, "g");
			let m: RegExpExecArray | null;
			while ((m = re.exec(line)) !== null) {
				if (inRanges(m.index, code)) continue;
				const inner = m[1];
				const parsed = parseInner(inner);
				if (parsed.text.trim().length === 0) continue;
				const from = offset + m.index;
				const to = from + m[0].length;
				result.push({
					from,
					to,
					innerFrom: from + 2 + parsed.emojiLength,
					innerTo: to - 2,
					colour: parsed.colour,
					text: parsed.text,
					line: i + 1,
				});
			}
		}
		offset += line.length + 1;
	}
	return result;
}

export function highlightAt(highlights: Highlight[], from: number, to: number): Highlight | undefined {
	return highlights.find((h) => from >= h.from && to <= h.to);
}

/** Finds the highlight that matches a previously listed one, using the current document. */
export function relocateHighlight(doc: string, previous: Highlight): Highlight | undefined {
	const current = findHighlights(doc);
	const exact = current.find((h) => h.from === previous.from && h.text === previous.text);
	if (exact) return exact;
	const sameText = current.filter((h) => h.text === previous.text && h.colour === previous.colour);
	if (sameText.length === 0) return undefined;
	let best = sameText[0];
	for (const h of sameText) {
		if (Math.abs(h.from - previous.from) < Math.abs(best.from - previous.from)) best = h;
	}
	return best;
}

export function countByColour(highlights: Highlight[]): Record<ColourKey, number> {
	const counts: Record<ColourKey, number> = {
		red: 0,
		orange: 0,
		yellow: 0,
		green: 0,
		blue: 0,
		purple: 0,
		none: 0,
	};
	for (const h of highlights) counts[h.colour] += 1;
	return counts;
}

export function filterHighlights(highlights: Highlight[], filter: ColourKey | "all"): Highlight[] {
	if (filter === "all") return highlights;
	return highlights.filter((h) => h.colour === filter);
}

/** Wraps text in highlight marks with the colour emoji straight after the opening marks. */
export function wrapText(text: string, colour: ColourId): string {
	return "==" + colourById(colour).emoji + text + "==";
}

export interface Edit {
	from: number;
	to: number;
	insert: string;
}

interface Segment {
	from: number;
	to: number;
	text: string;
}

/** Length of a leading list, task or quote marker on a line, including trailing spaces. */
export function prefixLength(line: string): number {
	const m = /^\s*(?:(?:>\s*)+)?(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?/.exec(line);
	return m ? m[0].length : 0;
}

/**
 * Splits a selection into paragraph segments, keeping offsets.
 * Blank lines separate paragraphs. Lines that follow each other without a blank line form one paragraph.
 * List and quote markers at the start of a line stay outside the segment.
 * A list item on its own line is its own segment.
 */
export function splitSegments(text: string, baseOffset: number): Segment[] {
	const segments: Segment[] = [];
	const lines = text.split("\n");
	let offset = 0;
	let current: { from: number; to: number } | null = null;
	const flush = (): void => {
		if (current) {
			segments.push({
				from: current.from,
				to: current.to,
				text: text.slice(current.from - baseOffset, current.to - baseOffset),
			});
			current = null;
		}
	};
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.length === 0) {
			flush();
		} else {
			const prefix = prefixLength(line);
			const lead = line.length - line.trimStart().length;
			const start = baseOffset + offset + Math.max(prefix, lead);
			const end = baseOffset + offset + lead + trimmed.length;
			const isItem = prefix > lead;
			if (end <= start) {
				flush();
			} else if (isItem) {
				flush();
				current = { from: start, to: end };
			} else if (current) {
				current.to = end;
			} else {
				current = { from: start, to: end };
			}
		}
		offset += line.length + 1;
	}
	flush();
	return segments;
}

/** Removes highlight marks from a piece of text, keeping the words. */
function stripMarks(text: string): string {
	return text.replace(new RegExp(HIGHLIGHT_PATTERN, "g"), (_all, inner: string) => {
		return parseInner(inner).text;
	});
}

/** Wraps a segment that may span several lines. Each line keeps its own marks off line breaks. */
function wrapSegment(plain: string, colour: ColourId): string {
	const parts = plain.split("\n");
	return parts
		.map((part) => {
			const lead = part.length - part.trimStart().length;
			const body = part.trim();
			if (body.length === 0) return part;
			return part.slice(0, lead) + wrapText(body, colour) + part.slice(lead + body.length);
		})
		.join("\n");
}

/**
 * Builds the edits needed to apply a colour to a selection range.
 * Existing highlights inside the selection are replaced. Each paragraph gets its own highlight,
 * and a paragraph that runs over several lines is marked line by line so the marks stay valid.
 */
export function buildApplyEdits(
	doc: string,
	selFrom: number,
	selTo: number,
	colour: ColourId,
): Edit[] {
	const highlights = findHighlights(doc);
	// Selection inside a single existing highlight: change its colour only.
	const inside = highlightAt(highlights, selFrom, selTo);
	if (inside) {
		return [
			{
				from: inside.from,
				to: inside.to,
				insert: wrapText(inside.text, colour),
			},
		];
	}
	const edits: Edit[] = [];
	const selected = doc.slice(selFrom, selTo);
	const segments = splitSegments(selected, selFrom);
	for (const seg of segments) {
		// Expand over highlights that overlap this segment so marks never nest.
		const overlapping = highlights.filter((h) => h.from < seg.to && h.to > seg.from);
		let from = seg.from;
		let to = seg.to;
		for (const h of overlapping) {
			if (h.from < from) from = h.from;
			if (h.to > to) to = h.to;
		}
		const original = doc.slice(from, to);
		const plain = stripMarks(original);
		edits.push({ from, to, insert: wrapSegment(plain, colour) });
	}
	return mergeOverlapping(doc, edits, colour);
}

/** Joins edits whose ranges overlap into one edit that covers both, so nothing is dropped. */
function mergeOverlapping(doc: string, edits: Edit[], colour: ColourId): Edit[] {
	const sorted = [...edits].sort((a, b) => a.from - b.from);
	const groups: Array<{ from: number; to: number }> = [];
	for (const e of sorted) {
		const last = groups[groups.length - 1];
		if (last && e.from < last.to) {
			if (e.to > last.to) last.to = e.to;
		} else {
			groups.push({ from: e.from, to: e.to });
		}
	}
	if (groups.length === sorted.length) return sorted;
	return groups.map((g) => ({
		from: g.from,
		to: g.to,
		insert: wrapSegment(stripMarks(doc.slice(g.from, g.to)), colour),
	}));
}

/** Builds the edits needed to remove highlight marks that touch a range. */
export function buildRemoveEdits(doc: string, selFrom: number, selTo: number): Edit[] {
	const highlights = findHighlights(doc);
	const hit = highlights.filter((h) => {
		if (selFrom === selTo) return selFrom >= h.from && selFrom <= h.to;
		return h.from < selTo && h.to > selFrom;
	});
	return hit.map((h) => ({ from: h.from, to: h.to, insert: h.text }));
}

/** True when any part of the range lies inside fenced code or inline code. */
export function rangeTouchesCode(doc: string, from: number, to: number): boolean {
	const flags = codeLineFlags(doc);
	const lines = doc.split("\n");
	let offset = 0;
	for (let i = 0; i < lines.length; i++) {
		const lineFrom = offset;
		const lineTo = offset + lines[i].length;
		const overlaps = from <= lineTo && to >= lineFrom;
		if (overlaps) {
			if (flags[i]) return true;
			const ranges = inlineCodeRanges(lines[i]);
			for (const [a, b] of ranges) {
				const rf = lineFrom + a;
				const rt = lineFrom + b;
				if (from < rt && to > rf) return true;
			}
		}
		offset += lines[i].length + 1;
	}
	return false;
}

export function countWords(text: string): number {
	const trimmed = text.trim();
	if (trimmed.length === 0) return 0;
	return trimmed.split(/\s+/).length;
}

export function wordCountLabel(text: string): string {
	const n = countWords(text);
	return n + (n === 1 ? " word selected" : " words selected");
}

function groupByColour(highlights: Highlight[]): Array<{ colour: ColourKey; items: Highlight[] }> {
	const order: ColourKey[] = ["red", "orange", "yellow", "green", "blue", "purple", "none"];
	const groups: Array<{ colour: ColourKey; items: Highlight[] }> = [];
	for (const key of order) {
		const items = highlights.filter((h) => h.colour === key);
		if (items.length > 0) groups.push({ colour: key, items });
	}
	return groups;
}

export function highlightsToMarkdown(
	highlights: Highlight[],
	meanings: Record<ColourId, string>,
	title?: string,
): string {
	const parts: string[] = [];
	if (title) parts.push("# " + title, "");
	for (const group of groupByColour(highlights)) {
		parts.push("## " + colourLabel(group.colour, meanings));
		for (const h of group.items) {
			parts.push("- " + h.text.replace(/\s+/g, " ").trim());
		}
		parts.push("");
	}
	return parts.join("\n").replace(/\n+$/, "") + "\n";
}

interface OldHighlight {
	from: number;
	to: number;
	colour: ColourKey;
	text: string;
}

const OLD_COLOUR_WORDS: Record<string, ColourId> = {
	red: "red",
	orange: "orange",
	yellow: "yellow",
	green: "green",
	blue: "blue",
	purple: "purple",
};

/** Finds old style highlights written as <mark class="hl-colour">text</mark>, skipping code. */
export function findOldHighlights(text: string): OldHighlight[] {
	const result: OldHighlight[] = [];
	const flags = codeLineFlags(text);
	const lines = text.split("\n");
	let offset = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (!flags[i]) {
			const code = inlineCodeRanges(line);
			const re = /<mark\s+class\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/mark>/gi;
			let m: RegExpExecArray | null;
			while ((m = re.exec(line)) !== null) {
				if (inRanges(m.index, code)) continue;
				const classes = m[1].split(/\s+/);
				const hl = classes.find((c) => c.toLowerCase().startsWith("hl-"));
				if (!hl) continue;
				const word = hl.slice(3).toLowerCase();
				const colour: ColourKey = OLD_COLOUR_WORDS[word] ?? "none";
				result.push({
					from: offset + m.index,
					to: offset + m.index + m[0].length,
					colour,
					text: m[2],
				});
			}
		}
		offset += line.length + 1;
	}
	return result;
}

/** Builds one edit per old highlight, so the rest of the note is not touched. */
export function buildConvertEdits(text: string): Edit[] {
	return findOldHighlights(text).map((f) => {
		const inner = f.text.replace(/==/g, "");
		return {
			from: f.from,
			to: f.to,
			insert: f.colour === "none" ? "==" + inner + "==" : wrapText(inner, f.colour),
		};
	});
}

export function convertOldHighlights(text: string): { text: string; count: number } {
	const edits = buildConvertEdits(text);
	if (edits.length === 0) return { text, count: 0 };
	let out = "";
	let last = 0;
	for (const e of edits) {
		out += text.slice(last, e.from) + e.insert;
		last = e.to;
	}
	out += text.slice(last);
	return { text: out, count: edits.length };
}

export function uniqueNoteName(base: string, exists: (name: string) => boolean): string {
	if (!exists(base)) return base;
	let n = 2;
	while (exists(base + " " + n)) n += 1;
	return base + " " + n;
}

export function sanitizeFileName(name: string): string {
	const cleaned = name.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
	return cleaned.length > 0 ? cleaned : "Note";
}

/** Moves a focus index by a delta, wrapping around. */
export function moveFocus(index: number, delta: number, count: number): number {
	if (count <= 0) return 0;
	return (((index + delta) % count) + count) % count;
}

/** True when a key press should reach the popover rather than the note. */
export function isPopoverKey(key: string): boolean {
	return (
		(key >= "0" && key <= "6" && key.length === 1) ||
		key === "Escape" ||
		key === "Enter" ||
		key === "Tab" ||
		key === " " ||
		key.startsWith("Arrow")
	);
}
