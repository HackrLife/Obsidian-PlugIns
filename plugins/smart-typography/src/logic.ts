export interface Rules {
	doubleQuotes: boolean;
	singleQuotes: boolean;
	enDash: boolean;
	ellipsis: boolean;
}

export const LEFT_DOUBLE = "\u201C";
export const RIGHT_DOUBLE = "\u201D";
export const LEFT_SINGLE = "\u2018";
export const RIGHT_SINGLE = "\u2019";
export const EN_DASH = "\u2013";
export const ELLIPSIS = "\u2026";

export interface Replacement {
	/** Number of characters before the cursor that are replaced. */
	deleteBefore: number;
	/** Text that takes their place. */
	insert: string;
	/** The characters the user actually typed (what Backspace restores). */
	original: string;
}

/** True when the typed character could be converted by some rule. */
export function isTriggerChar(typed: string): boolean {
	return typed === '"' || typed === "'" || typed === "-" || typed === ".";
}

/**
 * Decide whether a quote typed after `before` should open a quote.
 * A quote opens after nothing, whitespace, or an opening bracket or dash.
 */
export function isOpeningContext(before: string): boolean {
	if (before.length === 0) return true;
	const prev = before[before.length - 1];
	if (/\s/.test(prev)) return true;
	return /[([{<\u00AB\u2013\u2014\u201C\u2018]/.test(prev);
}

/**
 * Work out the replacement for a typed character, given the text on the
 * line before the cursor (not including the typed character).
 * Returns null when nothing should change.
 */
export function replacementForTyped(
	typed: string,
	before: string,
	rules: Rules
): Replacement | null {
	if (typed === '"' && rules.doubleQuotes) {
		return {
			deleteBefore: 0,
			insert: isOpeningContext(before) ? LEFT_DOUBLE : RIGHT_DOUBLE,
			original: '"',
		};
	}
	if (typed === "'" && rules.singleQuotes) {
		return {
			deleteBefore: 0,
			insert: isOpeningContext(before) ? LEFT_SINGLE : RIGHT_SINGLE,
			original: "'",
		};
	}
	if (typed === "-" && rules.enDash && before.endsWith("-")) {
		// Leave a longer run of hyphens (for example "---") alone.
		if (before.endsWith("--")) return null;
		return { deleteBefore: 1, insert: EN_DASH, original: "--" };
	}
	if (typed === "." && rules.ellipsis && before.endsWith("..")) {
		if (before.endsWith("...")) return null;
		return { deleteBefore: 2, insert: ELLIPSIS, original: "..." };
	}
	return null;
}

/** True when the typed character can convert under the switched-on rules. */
export function canTrigger(typed: string, rules: Rules): boolean {
	if (typed === '"') return rules.doubleQuotes;
	if (typed === "'") return rules.singleQuotes;
	if (typed === "-") return rules.enDash;
	if (typed === ".") return rules.ellipsis;
	return false;
}

export interface ConvertResult {
	text: string;
	changes: number;
}

interface FenceInfo {
	ch: string;
	len: number;
	/** True when nothing but whitespace follows the fence characters. */
	bare: boolean;
}

function parseFence(line: string): FenceInfo | null {
	const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
	if (!m) return null;
	return { ch: m[1][0], len: m[1].length, bare: m[2].trim() === "" };
}

/**
 * Convert straight punctuation in a piece of text. Inline code spans and
 * fenced code blocks are left untouched. `prefix` is the text before the
 * selection on its line. It decides how a leading quote should face and
 * whether the text starts inside an inline code span.
 */
export function convertText(
	text: string,
	rules: Rules,
	prefix = ""
): ConvertResult {
	let changes = 0;
	let out = "";
	const lines = text.split("\n");
	let fence: FenceInfo | null = null;

	for (let li = 0; li < lines.length; li++) {
		const line = lines[li];
		const linePrefix = li === 0 ? prefix : "";
		const sep = li < lines.length - 1 ? "\n" : "";
		const f = parseFence(line);
		if (fence === null) {
			if (f) {
				fence = f;
				out += line + sep;
				continue;
			}
		} else {
			if (f && f.bare && f.ch === fence.ch && f.len >= fence.len) {
				fence = null;
			}
			out += line + sep;
			continue;
		}
		const result = convertLine(line, rules, linePrefix);
		changes += result.changes;
		out += result.text + sep;
	}
	return { text: out, changes };
}

function convertLine(line: string, rules: Rules, prefix: string): ConvertResult {
	// If a backtick span was opened before this text, the start is code.
	const openTicks = openCodeFenceLength(prefix);
	let head = "";
	let rest = line;
	if (openTicks > 0) {
		const fence = "`".repeat(openTicks);
		const close = findClosingFence(line, fence, 0);
		if (close === -1) {
			return { text: line, changes: 0 };
		}
		head = line.slice(0, close + openTicks);
		rest = line.slice(close + openTicks);
	}
	const segments = splitInlineCode(rest);
	let changes = 0;
	let out = head;
	let context = prefix + head;
	for (let si = 0; si < segments.length; si++) {
		const seg = segments[si];
		if (seg.code) {
			out += seg.text;
			context += seg.text;
			continue;
		}
		const result = convertPlain(seg.text, rules, context);
		changes += result.changes;
		out += result.text;
		context += result.text;
	}
	return { text: out, changes };
}

function convertPlain(text: string, rules: Rules, prefix: string): ConvertResult {
	let changes = 0;
	let out = "";
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		const before = prefix + out;
		if (ch === '"' && rules.doubleQuotes) {
			out += isOpeningContext(before) ? LEFT_DOUBLE : RIGHT_DOUBLE;
			changes++;
			i++;
			continue;
		}
		if (ch === "'" && rules.singleQuotes) {
			out += isOpeningContext(before) ? LEFT_SINGLE : RIGHT_SINGLE;
			changes++;
			i++;
			continue;
		}
		if (ch === "-" && rules.enDash) {
			let run = 0;
			while (text[i + run] === "-") run++;
			const prev = before[before.length - 1];
			if (run === 2 && prev !== "-") {
				out += EN_DASH;
				changes++;
				i += 2;
				continue;
			}
			out += text.slice(i, i + run);
			i += run;
			continue;
		}
		if (ch === "." && rules.ellipsis) {
			let run = 0;
			while (text[i + run] === ".") run++;
			const prev = before[before.length - 1];
			if (run === 3 && prev !== ".") {
				out += ELLIPSIS;
				changes += 1;
				i += 3;
				continue;
			}
			out += text.slice(i, i + run);
			i += run;
			continue;
		}
		out += ch;
		i++;
	}
	return { text: out, changes };
}

export interface Segment {
	text: string;
	code: boolean;
}

/** Split a line into plain text and inline code spans (backtick delimited). */
export function splitInlineCode(line: string): Segment[] {
	const segments: Segment[] = [];
	let i = 0;
	let plainStart = 0;
	while (i < line.length) {
		if (line[i] !== "`") {
			i++;
			continue;
		}
		let ticks = 0;
		while (line[i + ticks] === "`") ticks++;
		const fence = "`".repeat(ticks);
		const close = findClosingFence(line, fence, i + ticks);
		if (close === -1) {
			i += ticks;
			continue;
		}
		if (i > plainStart) {
			segments.push({ text: line.slice(plainStart, i), code: false });
		}
		segments.push({ text: line.slice(i, close + ticks), code: true });
		i = close + ticks;
		plainStart = i;
	}
	if (plainStart < line.length) {
		segments.push({ text: line.slice(plainStart), code: false });
	}
	return segments;
}

function findClosingFence(line: string, fence: string, from: number): number {
	let i = from;
	while (i < line.length) {
		const idx = line.indexOf(fence, i);
		if (idx === -1) return -1;
		// The run of backticks must be exactly the same length.
		let end = idx + fence.length;
		while (line[end] === "`") end++;
		if (end - idx === fence.length) return idx;
		i = end;
	}
	return -1;
}

/**
 * Length of the backtick run that is still open at the end of `lineBefore`,
 * or 0 when the text ends outside any inline code span.
 */
export function openCodeFenceLength(lineBefore: string): number {
	let i = 0;
	let open = 0;
	while (i < lineBefore.length) {
		if (lineBefore[i] !== "`") {
			i++;
			continue;
		}
		let ticks = 0;
		while (lineBefore[i + ticks] === "`") ticks++;
		if (open === 0) {
			open = ticks;
		} else if (open === ticks) {
			open = 0;
		}
		i += ticks;
	}
	return open;
}

/** True when the cursor offset on a line sits inside an inline code span. */
export function isInsideInlineCode(lineBefore: string): boolean {
	return openCodeFenceLength(lineBefore) > 0;
}

function isCloser(s: string): boolean {
	const t = s.trim();
	return t === "---" || t === "...";
}

function looksLikeFrontmatterLine(s: string): boolean {
	return /^[A-Za-z0-9_][\w .-]*:(\s|$)|^\s*-\s|^\s*#/.test(s);
}

/**
 * Index of the last frontmatter line, or -1 when the note does not start
 * with frontmatter. Frontmatter opens with a `---` line and is closed by a
 * later `---` or `...` line. While it is still being typed (no closing line
 * yet), it counts as frontmatter when the first line after the opening
 * marker looks like a key, a list item or a comment; in that case the end
 * is the last line. A lone `---` rule followed by ordinary text and no
 * closing line is not frontmatter. A closed block must have an empty body
 * or key-like first line; text between two rules is not frontmatter.
 */
export function frontmatterEnd(lines: string[]): number {
	if (lines.length === 0 || lines[0].trim() !== "---") return -1;
	if (lines.length === 1) return 0;
	const second = lines[1];
	if (!isCloser(second) && !looksLikeFrontmatterLine(second)) return -1;
	for (let i = 1; i < lines.length; i++) {
		if (isCloser(lines[i])) return i;
	}
	// Still being typed: no closing line yet.
	return lines.length - 1;
}

/**
 * Work out which lines of a document are inside frontmatter or a fenced
 * code block. `lines` is the document split by line; the returned array has
 * one boolean per line (true means protected).
 */
export function protectedLines(lines: string[]): boolean[] {
	const result: boolean[] = new Array<boolean>(lines.length).fill(false);
	let start = 0;
	const end = frontmatterEnd(lines);
	if (end !== -1) {
		for (let i = 0; i <= end; i++) result[i] = true;
		start = end + 1;
	}
	let fence: FenceInfo | null = null;
	for (let i = start; i < lines.length; i++) {
		const f = parseFence(lines[i]);
		if (fence === null) {
			if (f) {
				fence = f;
				result[i] = true;
			}
		} else {
			result[i] = true;
			if (f && f.bare && f.ch === fence.ch && f.len >= fence.len) {
				fence = null;
			}
		}
	}
	return result;
}

/**
 * Whether line `target` (zero based) is protected, given the lines of the
 * note. The lines may be the whole note or any prefix of it that reaches at
 * least the target line; a note that starts with `---` should be passed in
 * full so a later closing line can be seen.
 */
export function isLineProtected(lines: string[], target: number): boolean {
	if (target < 0 || target >= lines.length) return false;
	return protectedLines(lines)[target];
}

/** True when any rule is switched on. */
export function anyRuleOn(rules: Rules): boolean {
	return rules.doubleQuotes || rules.singleQuotes || rules.enDash || rules.ellipsis;
}
