export type ButtonId =
	| "bold"
	| "italic"
	| "strikethrough"
	| "highlight"
	| "heading"
	| "bullet"
	| "numbered"
	| "task"
	| "quote"
	| "code"
	| "link"
	| "table"
	| "clear";

export interface ButtonState {
	id: ButtonId;
	enabled: boolean;
}

export const DEFAULT_ORDER: ButtonId[] = [
	"bold",
	"italic",
	"strikethrough",
	"highlight",
	"heading",
	"bullet",
	"numbered",
	"task",
	"quote",
	"code",
	"link",
	"table",
	"clear",
];

export function defaultButtons(): ButtonState[] {
	return DEFAULT_ORDER.map((id) => ({ id, enabled: true }));
}

/**
 * Restores a saved button list: drops unknown or duplicate ids, appends
 * any missing buttons at the end (enabled), keeps saved order and state.
 */
export function normalizeButtons(saved: unknown): ButtonState[] {
	const result: ButtonState[] = [];
	const seen = new Set<string>();
	if (Array.isArray(saved)) {
		for (const item of saved) {
			if (typeof item !== "object" || item === null) continue;
			const rec = item as Record<string, unknown>;
			const id = rec.id;
			if (typeof id !== "string") continue;
			if (!(DEFAULT_ORDER as string[]).includes(id)) continue;
			if (seen.has(id)) continue;
			seen.add(id);
			result.push({
				id: id as ButtonId,
				enabled: typeof rec.enabled === "boolean" ? rec.enabled : true,
			});
		}
	}
	for (const id of DEFAULT_ORDER) {
		if (!seen.has(id)) result.push({ id, enabled: true });
	}
	return result;
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
	if (
		from < 0 ||
		from >= list.length ||
		to < 0 ||
		to >= list.length ||
		from === to
	) {
		return list.slice();
	}
	const copy = list.slice();
	const [item] = copy.splice(from, 1);
	copy.splice(to, 0, item);
	return copy;
}

export interface Marker {
	open: string;
	close: string;
}

export const MARKERS: Record<string, Marker> = {
	bold: { open: "**", close: "**" },
	italic: { open: "*", close: "*" },
	strikethrough: { open: "~~", close: "~~" },
	highlight: { open: "==", close: "==" },
	code: { open: "`", close: "`" },
};

export interface WrapResult {
	text: string;
	/** Cursor start offset within the returned text. */
	from: number;
	/** Cursor end offset within the returned text. */
	to: number;
}

/** Counts non-overlapping occurrences of a marker in text. */
function countMarker(text: string, marker: string): number {
	let count = 0;
	let i = 0;
	while (i <= text.length - marker.length) {
		if (text.startsWith(marker, i)) {
			count++;
			i += marker.length;
		} else {
			i++;
		}
	}
	return count;
}

/**
 * Finds the marker pair that currently wraps the whole text for the given
 * open/close, including underscore forms for bold and italic.
 * Returns the inner text and the pair used, or null if not one wrapped span.
 */
function unwrapSpan(
	text: string,
	open: string,
	close: string,
): { inner: string; open: string; close: string } | null {
	const candidates: Marker[] = [{ open, close }];
	if (open === "**" && close === "**") candidates.push({ open: "__", close: "__" });
	if (open === "*" && close === "*") candidates.push({ open: "_", close: "_" });

	for (const c of candidates) {
		if (text.length <= c.open.length + c.close.length) continue;
		if (!text.startsWith(c.open) || !text.endsWith(c.close)) continue;
		const inner = text.slice(c.open.length, text.length - c.close.length);
		if (inner.trim().length === 0) continue;

		if (c.open === "*") {
			// Italic with asterisks: the inner text must keep its own bold
			// markers balanced, and any lone asterisk means two separate spans.
			const stripped = inner.replace(/\*\*[^*]+\*\*/g, "");
			if (stripped.includes("*")) continue;
			if (!/^\*\*|\*\*$/.test(inner) && inner.startsWith("*")) continue;
			return { inner, open: c.open, close: c.close };
		}
		if (c.open === "_") {
			if (inner.includes("_")) continue;
			return { inner, open: c.open, close: c.close };
		}
		if (c.open === "**" || c.open === "__") {
			// Reject two separate bold spans such as **a** and **b**.
			if (inner.includes(c.open)) continue;
			return { inner, open: c.open, close: c.close };
		}
		if (c.open === c.close) {
			if (inner.includes(c.open)) continue;
			return { inner, open: c.open, close: c.close };
		}
		if (inner.includes(c.open) || inner.includes(c.close)) continue;
		return { inner, open: c.open, close: c.close };
	}
	return null;
}

function isWrapped(text: string, open: string, close: string): boolean {
	return unwrapSpan(text, open, close) !== null;
}

/**
 * Wraps one piece of text (no line breaks) in markers, or removes the
 * markers when the text is already one wrapped span. Surrounding whitespace
 * stays outside the markers.
 */
export function toggleWrapText(
	text: string,
	open: string,
	close: string,
): WrapResult {
	if (text.length === 0) {
		return { text: open + close, from: open.length, to: open.length };
	}
	const lead = /^\s*/.exec(text)?.[0] ?? "";
	const trail = /\s*$/.exec(text)?.[0] ?? "";
	if (lead.length === text.length) {
		// Only whitespace: nothing to format.
		return { text, from: 0, to: text.length };
	}
	const core = text.slice(lead.length, text.length - trail.length);
	const span = unwrapSpan(core, open, close);
	if (span) {
		const out = lead + span.inner + trail;
		return { text: out, from: lead.length, to: lead.length + span.inner.length };
	}
	const out = lead + open + core + close + trail;
	const start = lead.length + open.length;
	return { text: out, from: start, to: start + core.length };
}

/**
 * Splits a line into the Markdown prefix (indent, heading, list, task or
 * quote marker) and the text after it. Markers go around the text only.
 */
function splitPrefix(line: string): { prefix: string; body: string } {
	const m =
		/^(\s*(?:#{1,6}\s+|(?:>\s?)+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+))/.exec(
			line,
		);
	if (m) return { prefix: m[1], body: line.slice(m[1].length) };
	const lead = /^\s*/.exec(line)?.[0] ?? "";
	return { prefix: lead, body: line.slice(lead.length) };
}

/**
 * Wraps or unwraps a selection. A multi-line selection is handled line by
 * line; blank lines are left alone and list, quote and heading prefixes stay
 * outside the markers. If every non-blank line is already wrapped the markers
 * are removed, otherwise they are added to each line.
 */
export function toggleWrap(
	selection: string,
	open: string,
	close: string,
): WrapResult {
	if (!selection.includes("\n")) {
		const { prefix, body } = splitPrefix(selection);
		if (prefix.trim().length === 0 || body.trim().length === 0) {
			return toggleWrapText(selection, open, close);
		}
		const r = toggleWrapText(body, open, close);
		return {
			text: prefix + r.text,
			from: prefix.length + r.from,
			to: prefix.length + r.to,
		};
	}
	const lines = selection.split("\n");
	const parts = lines.map(splitPrefix);
	const content = parts.filter((p) => p.body.trim().length > 0);
	const allWrapped =
		content.length > 0 &&
		content.every((p) => isWrapped(p.body.trim(), open, close));
	const mapped = parts.map((p) => {
		if (p.body.trim().length === 0) return p.prefix + p.body;
		if (allWrapped) return p.prefix + toggleWrapText(p.body, open, close).text;
		if (isWrapped(p.body.trim(), open, close)) return p.prefix + p.body;
		return p.prefix + toggleWrapText(p.body, open, close).text;
	});
	const text = mapped.join("\n");
	return { text, from: 0, to: text.length };
}

export type LinePrefixKind =
	| "bullet"
	| "numbered"
	| "task"
	| "quote"
	| "heading";

const HEADING_RE = /^(#{1,6})\s+/;
const TASK_RE = /^(\s*)[-*+]\s+\[[ xX]\]\s+/;
const BULLET_RE = /^(\s*)[-*+]\s+/;
const NUMBERED_RE = /^(\s*)\d+[.)]\s+/;
const QUOTE_RE = /^(\s*)>\s?/;

export interface LineInfo {
	indent: string;
	body: string;
	kind: LinePrefixKind | "none";
	level: number;
}

export function parseLine(line: string): LineInfo {
	let m = HEADING_RE.exec(line);
	if (m) {
		return {
			indent: "",
			body: line.slice(m[0].length),
			kind: "heading",
			level: m[1].length,
		};
	}
	m = TASK_RE.exec(line);
	if (m) {
		return {
			indent: m[1],
			body: line.slice(m[0].length),
			kind: "task",
			level: 0,
		};
	}
	m = BULLET_RE.exec(line);
	if (m) {
		return {
			indent: m[1],
			body: line.slice(m[0].length),
			kind: "bullet",
			level: 0,
		};
	}
	m = NUMBERED_RE.exec(line);
	if (m) {
		return {
			indent: m[1],
			body: line.slice(m[0].length),
			kind: "numbered",
			level: 0,
		};
	}
	m = QUOTE_RE.exec(line);
	if (m) {
		return {
			indent: m[1],
			body: line.slice(m[0].length),
			kind: "quote",
			level: 0,
		};
	}
	const lead = /^\s*/.exec(line);
	const indent = lead ? lead[0] : "";
	return {
		indent,
		body: line.slice(indent.length),
		kind: "none",
		level: 0,
	};
}

function prefixFor(kind: LinePrefixKind, level: number, index: number): string {
	switch (kind) {
		case "bullet":
			return "- ";
		case "numbered":
			return `${index + 1}. `;
		case "task":
			return "- [ ] ";
		case "quote":
			return "> ";
		case "heading":
			return "#".repeat(Math.min(6, Math.max(1, level))) + " ";
	}
}

/**
 * Switches a set of lines to the given prefix kind. If every non-blank line
 * already has exactly that kind (and level), the prefix is removed.
 * Applying a different kind replaces the existing prefix of the line.
 */
export function toggleLinePrefix(
	lines: string[],
	kind: LinePrefixKind,
	level = 1,
): string[] {
	const infos = lines.map(parseLine);
	const content = infos.filter((i) => i.body.trim().length > 0);
	const allSame =
		content.length > 0 &&
		content.every(
			(i) => i.kind === kind && (kind !== "heading" || i.level === level),
		);
	let counter = 0;
	return lines.map((line, idx) => {
		const info = infos[idx];
		if (line.trim().length === 0) return line;
		if (allSame) {
			return info.indent + info.body;
		}
		const prefix = prefixFor(kind, level, counter);
		counter++;
		if (kind === "heading") {
			return prefix + info.body;
		}
		return info.indent + prefix + info.body;
	});
}

/** Removes a heading prefix from each line, leaving other lines alone. */
export function removeHeading(lines: string[]): string[] {
	return lines.map((line) => {
		const info = parseLine(line);
		return info.kind === "heading" ? info.body : line;
	});
}

/** Removes inline Markdown formatting from one line of text. */
function clearInline(line: string): string {
	// Split out inline code so its contents are left alone.
	const parts = line.split(/(`[^`\n]+`)/);
	return parts
		.map((part) => {
			if (part.length >= 2 && part.startsWith("`") && part.endsWith("`")) {
				return part.slice(1, -1);
			}
			let out = part;
			out = out.replace(/\*\*\*(\S(?:[^*\n]*\S)?)\*\*\*/g, "$1");
			out = out.replace(/\*\*(\S(?:[^*\n]*\S)?)\*\*/g, "$1");
			// Underscore emphasis is skipped when the closing marker is followed
			// by a word character or a file-name joiner such as a dot or slash,
			// so names like __init__.py stay intact.
			out = out.replace(
				/(^|[^\w])__(\S(?:[^_\n]*\S)?)__(?![\w./\\-])/g,
				"$1$2",
			);
			out = out.replace(/~~(\S(?:[^~\n]*\S)?)~~/g, "$1");
			out = out.replace(/==(\S(?:[^=\n]*\S)?)==/g, "$1");
			out = out.replace(/(^|[^*\w])\*(\S(?:[^*\n]*\S)?)\*(?![*\w])/g, "$1$2");
			out = out.replace(
				/(^|[^_\w])_(\S(?:[^_\n]*\S)?)_(?![_\w./\\-])/g,
				"$1$2",
			);
			return out;
		})
		.join("");
}

/**
 * Removes inline Markdown formatting and line prefixes from text.
 * Lines inside fenced code blocks are left unchanged.
 */
export function clearFormatting(text: string): string {
	let inFence = false;
	const lines = text.split("\n").map((line) => {
		if (/^\s*```/.test(line)) {
			inFence = !inFence;
			return line;
		}
		if (inFence) return line;
		let out = line;
		const info = parseLine(out);
		if (info.kind !== "none") {
			out = info.indent + info.body;
		}
		return clearInline(out);
	});
	return lines.join("\n");
}

export interface LinkResult {
	text: string;
	from: number;
	to: number;
}

/** Builds a Markdown link. The cursor selects the part to type next. */
export function buildLink(selection: string): LinkResult {
	const trimmed = selection.trim();
	if (trimmed.length === 0) {
		return { text: "[](url)", from: 1, to: 1 };
	}
	if (/^(https?:\/\/|www\.)\S+$/i.test(trimmed)) {
		const out = `[](${trimmed})`;
		return { text: out, from: 1, to: 1 };
	}
	const out = `[${selection}](url)`;
	const start = selection.length + 3;
	return { text: out, from: start, to: start + 3 };
}

export interface CodeBlockResult {
	text: string;
	from: number;
	to: number;
}

/**
 * True when the text starts with a fence line and ends with a closing
 * fence line, so the code button should remove the fence.
 */
export function isFencedBlock(selection: string): boolean {
	const lines = selection.split("\n");
	return (
		lines.length >= 2 &&
		/^```/.test(lines[0]) &&
		lines[lines.length - 1].trim() === "```"
	);
}

/**
 * Removes a fenced code block from text that is already fenced. Other text
 * is returned unchanged, because multi-line code is formatted per line.
 */
export function toggleCodeBlock(selection: string): CodeBlockResult {
	if (isFencedBlock(selection)) {
		const lines = selection.split("\n");
		const inner = lines.slice(1, -1).join("\n");
		return { text: inner, from: 0, to: inner.length };
	}
	return { text: selection, from: 0, to: selection.length };
}

export function buildTable(rows = 2, cols = 2): string {
	const header =
		"| " +
		Array.from({ length: cols }, (_, i) => `Column ${i + 1}`).join(" | ") +
		" |";
	const divider = "| " + Array(cols).fill("---").join(" | ") + " |";
	const body = Array.from(
		{ length: rows },
		() => "| " + Array(cols).fill("   ").join(" | ") + " |",
	);
	return [header, divider, ...body].join("\n");
}

/** Maps a pixel width list to how many buttons fit. */
export function countFitting(
	widths: number[],
	available: number,
	moreWidth: number,
): number {
	const total = widths.reduce((a, b) => a + b, 0);
	if (total <= available) return widths.length;
	let used = moreWidth;
	let count = 0;
	for (const w of widths) {
		if (used + w > available) break;
		used += w;
		count++;
	}
	return count;
}

/** Exposed for tests: number of times a marker appears in text. */
export function markerCount(text: string, marker: string): number {
	return countMarker(text, marker);
}
