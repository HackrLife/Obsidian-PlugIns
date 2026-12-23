export interface CountOptions {
	countCode: boolean;
	countFrontMatter: boolean;
	countComments: boolean;
}

export interface TextStats {
	words: number;
	characters: number;
	charactersNoSpaces: number;
}

export const DEFAULT_READING_SPEED = 230;

// Han, Hiragana, Katakana, Hangul (common CJK punctuation is excluded on purpose).
const CJK_CHAR =
	/[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/g;

export function normalizeLineEndings(text: string): string {
	return text.replace(/\r\n?/g, "\n");
}

export function stripFrontMatter(text: string): string {
	const normalized = normalizeLineEndings(text).replace(/^\uFEFF/, "");
	const match = /^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(normalized);
	if (!match) return normalized;
	return normalized.slice(match[0].length);
}

export function stripCodeBlocks(text: string): string {
	const lines = normalizeLineEndings(text).split("\n");
	const out: string[] = [];
	let fence: string | null = null;
	for (const line of lines) {
		if (fence === null) {
			const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
			if (open) {
				fence = open[1];
				continue;
			}
			out.push(line);
		} else {
			const trimmed = line.trim();
			const ch = fence.charAt(0) === "`" ? "`" : "~";
			const closeRe = new RegExp("^" + ch + "{" + fence.length + ",}$");
			if (closeRe.test(trimmed)) {
				fence = null;
			}
		}
	}
	return out.join("\n");
}

export function stripComments(text: string): string {
	return text.replace(/%%[\s\S]*?%%/g, " ");
}

/**
 * Removes comments while leaving fenced code untouched, so a %% inside a code
 * block is never read as the start of a comment.
 */
export function stripCommentsOutsideCode(text: string): string {
	const lines = normalizeLineEndings(text).split("\n");
	const out: string[] = [];
	let buffer: string[] = [];
	let fence: string | null = null;

	const flush = () => {
		if (buffer.length > 0) {
			out.push(stripComments(buffer.join("\n")));
			buffer = [];
		}
	};

	for (const line of lines) {
		if (fence === null) {
			const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
			if (open) {
				flush();
				fence = open[1];
				out.push(line);
			} else {
				buffer.push(line);
			}
		} else {
			out.push(line);
			const trimmed = line.trim();
			const ch = fence.charAt(0) === "`" ? "`" : "~";
			const closeRe = new RegExp("^" + ch + "{" + fence.length + ",}$");
			if (closeRe.test(trimmed)) {
				fence = null;
			}
		}
	}
	flush();
	return out.join("\n");
}

export function applyCountOptions(text: string, options: CountOptions): string {
	let result = normalizeLineEndings(text);
	if (!options.countFrontMatter) result = stripFrontMatter(result);
	if (!options.countCode) result = stripCodeBlocks(result);
	if (!options.countComments) result = stripCommentsOutsideCode(result);
	return result;
}

export function countWords(text: string): number {
	if (!text) return 0;
	const cjk = text.match(CJK_CHAR);
	const cjkCount = cjk ? cjk.length : 0;
	const rest = text.replace(CJK_CHAR, " ");
	const tokens = rest.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t));
	return tokens.length + cjkCount;
}

export function computeStats(text: string): TextStats {
	const flat = normalizeLineEndings(text);
	return {
		words: countWords(flat),
		characters: flat.length,
		charactersNoSpaces: flat.replace(/\s/g, "").length,
	};
}

export function computeNoteStats(text: string, options: CountOptions): TextStats {
	return computeStats(applyCountOptions(text, options));
}

export function sanitizeReadingSpeed(value: unknown): number {
	let n: number;
	if (typeof value === "number") {
		n = value;
	} else if (typeof value === "string") {
		n = parseFloat(value);
	} else {
		return DEFAULT_READING_SPEED;
	}
	if (!isFinite(n) || n <= 0) return DEFAULT_READING_SPEED;
	return Math.round(n);
}

export function parseReadingSpeedInput(input: string): number | null {
	const trimmed = input.trim();
	if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
	const n = parseFloat(trimmed);
	if (!isFinite(n) || n <= 0) return null;
	return Math.round(n);
}

export function readingMinutes(words: number, wordsPerMinute: number): number {
	const speed = wordsPerMinute > 0 ? wordsPerMinute : DEFAULT_READING_SPEED;
	return words / speed;
}

export function formatReadingTime(words: number, wordsPerMinute: number): string {
	const minutes = readingMinutes(words, wordsPerMinute);
	if (minutes < 1) return "< 1 min";
	return `${Math.round(minutes)} min`;
}

export function formatNumber(n: number): string {
	return Math.round(n).toLocaleString("en-US");
}

export function formatWords(n: number): string {
	return `${formatNumber(n)} ${n === 1 ? "word" : "words"}`;
}

export interface StatusOptions {
	showReadingTime: boolean;
	showCharacters: boolean;
	wordsPerMinute: number;
}

/**
 * Builds the status bar text. A selection that contains at least one word is
 * shown as "N of M words"; a selection with no words (for example only
 * punctuation) falls back to the note count. Reading time is always the
 * reading time of the whole note, so it stays the same while selecting.
 */
export function formatStatus(
	note: TextStats,
	selection: TextStats | null,
	options: StatusOptions
): string {
	const parts: string[] = [];
	if (selection && selection.words > 0) {
		parts.push(`${formatNumber(selection.words)} of ${formatWords(note.words)}`);
		if (options.showCharacters) {
			parts.push(`${formatNumber(selection.characters)} characters`);
		}
	} else {
		parts.push(formatWords(note.words));
		if (options.showCharacters) {
			parts.push(`${formatNumber(note.characters)} characters`);
		}
	}
	if (options.showReadingTime && note.words > 0) {
		parts.push(formatReadingTime(note.words, options.wordsPerMinute));
	}
	return parts.join(" · ");
}
