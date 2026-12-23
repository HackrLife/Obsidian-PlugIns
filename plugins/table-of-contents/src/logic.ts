// Backtick built from its character code so it can sit safely inside strings.
const TICK = String.fromCharCode(96);
const FENCE = TICK + TICK + TICK;

export interface HeadingInfo {
	level: number;
	text: string;
	line: number;
}

export interface TocOptions {
	minLevel: number;
	maxLevel: number;
	title: string;
	numbered: boolean;
	collapse: boolean;
}

export interface TocDefaults {
	minLevel: number;
	maxLevel: number;
	title: string;
	numbered: boolean;
	collapse: boolean;
}

export type ParseResult =
	| { ok: true; options: TocOptions }
	| { ok: false; error: string };

export interface TocNode {
	heading: HeadingInfo;
	children: TocNode[];
}

const KNOWN_OPTIONS = ["minLevel", "maxLevel", "title", "numbered", "collapse"];

const INLINE_CODE_RE = new RegExp(TICK + "([^" + TICK + "]*)" + TICK, "g");
const FENCE_RE = new RegExp("^ {0,3}([" + TICK + "]{3,}|~{3,})");

// Private-use characters mark protected inline code while emphasis is removed.
const HOLD_OPEN = "\uE000";
const HOLD_CLOSE = "\uE001";
const HOLD_RE = new RegExp(HOLD_OPEN + "(\\d+)" + HOLD_CLOSE, "g");

function isWordChar(ch: string): boolean {
	return /\w/.test(ch);
}

/**
 * Remove emphasis markers made of `marker` (for example "**" or "_").
 * A pair is removed only when the opening marker has no word character
 * (or marker character) before it, is followed by a non-space character,
 * the closing marker follows a non-space character, and has no word
 * character (or marker character) after it.
 */
function stripEmphasis(input: string, marker: string): string {
	const mc = marker[0];
	const mlen = marker.length;
	let out = "";
	let i = 0;
	while (i < input.length) {
		if (input.startsWith(marker, i)) {
			const prev = i > 0 ? input[i - 1] : "";
			const opensOk = prev === "" || (!isWordChar(prev) && prev !== mc);
			const after = i + mlen < input.length ? input[i + mlen] : "";
			if (opensOk && after !== "" && !/\s/.test(after) && after !== mc) {
				// look for the closing marker
				let j = i + mlen + 1;
				let closeAt = -1;
				while (j + mlen <= input.length) {
					if (input.startsWith(marker, j)) {
						const before = input[j - 1];
						const next = j + mlen < input.length ? input[j + mlen] : "";
						const closesOk =
							!/\s/.test(before) &&
							before !== mc &&
							(next === "" || (!isWordChar(next) && next !== mc));
						if (closesOk) {
							closeAt = j;
							break;
						}
					}
					j++;
				}
				if (closeAt !== -1) {
					out += input.slice(i + mlen, closeAt);
					i = closeAt + mlen;
					continue;
				}
			}
		}
		out += input[i];
		i++;
	}
	return out;
}

/** Remove links, formatting and other markup so only plain text is left. */
export function stripMarkup(input: string): string {
	let s = input;
	// images: ![alt](url) -> alt
	s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
	// markdown links: [text](url) -> text
	s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
	// wikilinks with alias
	s = s.replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2");
	// wikilinks: [[target#section]] -> target > section
	s = s.replace(/!?\[\[([^\]]*)\]\]/g, (_m, t: string) => t.replace(/#/g, " > "));
	// inline code: keep the text as it is and shield it from emphasis rules
	const held: string[] = [];
	s = s.replace(INLINE_CODE_RE, (_m, code: string) => {
		held.push(code);
		return HOLD_OPEN + (held.length - 1) + HOLD_CLOSE;
	});
	// bold, then italic, for both * and _ markers
	s = stripEmphasis(s, "**");
	s = stripEmphasis(s, "__");
	s = stripEmphasis(s, "*");
	s = stripEmphasis(s, "_");
	// strikethrough, highlight
	s = s.replace(/~~(.+?)~~/g, "$1");
	s = s.replace(/==(.+?)==/g, "$1");
	// html tags
	s = s.replace(/<[^>]+>/g, "");
	// put protected code back
	s = s.replace(HOLD_RE, (_m, n: string) => held[parseInt(n, 10)]);
	s = s.replace(/\s+/g, " ").trim();
	return s;
}

/** Find headings in note text. Lines inside fenced code blocks are ignored. */
export function extractHeadings(text: string): HeadingInfo[] {
	const lines = text.split(/\r?\n/);
	const result: HeadingInfo[] = [];
	let fence: { char: string; len: number } | null = null;
	let i = 0;

	// skip front matter
	if (lines.length > 0 && lines[0].trim() === "---") {
		for (let j = 1; j < lines.length; j++) {
			if (lines[j].trim() === "---" || lines[j].trim() === "...") {
				i = j + 1;
				break;
			}
		}
	}

	for (; i < lines.length; i++) {
		const line = lines[i];
		const fenceMatch = FENCE_RE.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1];
			if (fence === null) {
				fence = { char: marker[0], len: marker.length };
			} else if (marker[0] === fence.char && marker.length >= fence.len) {
				const rest = line.slice(fenceMatch[0].length).trim();
				if (rest === "") fence = null;
			}
			continue;
		}
		if (fence !== null) continue;

		const m = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
		if (!m) continue;
		const plain = stripMarkup(m[2]);
		if (plain === "") continue;
		result.push({ level: m[1].length, text: plain, line: i });
	}
	return result;
}

function parseBool(value: string): boolean | null {
	const v = value.trim().toLowerCase();
	if (v === "true") return true;
	if (v === "false") return false;
	return null;
}

function parseLevel(value: string): number | null {
	const v = value.trim();
	if (!/^[1-6]$/.test(v)) return null;
	return parseInt(v, 10);
}

/** Parse the body of a toc block, applying defaults for missing options. */
export function parseOptions(source: string, defaults: TocDefaults): ParseResult {
	const options: TocOptions = {
		minLevel: defaults.minLevel,
		maxLevel: defaults.maxLevel,
		title: defaults.title,
		numbered: defaults.numbered,
		collapse: defaults.collapse,
	};

	const lines = source.split(/\r?\n/);
	for (const raw of lines) {
		const line = raw.trim();
		if (line === "") continue;
		const idx = line.indexOf(":");
		if (idx === -1) {
			return {
				ok: false,
				error: 'Unknown option "' + line + '". Accepted options: ' + KNOWN_OPTIONS.join(", ") + ".",
			};
		}
		const key = line.slice(0, idx).trim();
		const value = line.slice(idx + 1).trim();
		switch (key) {
			case "minLevel": {
				const n = parseLevel(value);
				if (n === null) {
					return { ok: false, error: 'Invalid minLevel "' + value + '". Accepted values: 1 to 6.' };
				}
				options.minLevel = n;
				break;
			}
			case "maxLevel": {
				const n = parseLevel(value);
				if (n === null) {
					return { ok: false, error: 'Invalid maxLevel "' + value + '". Accepted values: 1 to 6.' };
				}
				options.maxLevel = n;
				break;
			}
			case "title":
				options.title = value;
				break;
			case "numbered": {
				const b = parseBool(value);
				if (b === null) {
					return { ok: false, error: 'Invalid numbered "' + value + '". Accepted values: true, false.' };
				}
				options.numbered = b;
				break;
			}
			case "collapse": {
				const b = parseBool(value);
				if (b === null) {
					return { ok: false, error: 'Invalid collapse "' + value + '". Accepted values: true, false.' };
				}
				options.collapse = b;
				break;
			}
			default:
				return {
					ok: false,
					error: 'Unknown option "' + key + '". Accepted options: ' + KNOWN_OPTIONS.join(", ") + ".",
				};
		}
	}

	if (options.minLevel > options.maxLevel) {
		return { ok: false, error: "Minimum level must not be higher than maximum." };
	}
	return { ok: true, options };
}

export function emptyMessage(minLevel: number, maxLevel: number): string {
	return "No headings between levels " + minLevel + " and " + maxLevel + ".";
}

/** Headings within the level range, in document order. */
export function filterHeadings(
	headings: HeadingInfo[],
	minLevel: number,
	maxLevel: number
): HeadingInfo[] {
	return headings.filter((h) => h.level >= minLevel && h.level <= maxLevel);
}

/** Build a nested tree from a flat list of headings. */
export function buildTree(headings: HeadingInfo[]): TocNode[] {
	const roots: TocNode[] = [];
	const stack: TocNode[] = [];
	for (const heading of headings) {
		const node: TocNode = { heading, children: [] };
		while (stack.length > 0 && stack[stack.length - 1].heading.level >= heading.level) {
			stack.pop();
		}
		if (stack.length === 0) {
			roots.push(node);
		} else {
			stack[stack.length - 1].children.push(node);
		}
		stack.push(node);
	}
	return roots;
}

/** Build the default text of a toc block. */
export function buildBlock(defaults: TocDefaults, title?: string): string {
	const lines = [FENCE + "toc"];
	const t = title !== undefined ? title : defaults.title;
	if (t.trim() !== "") lines.push("title: " + t.trim());
	lines.push("minLevel: " + defaults.minLevel);
	lines.push("maxLevel: " + defaults.maxLevel);
	lines.push(FENCE);
	return lines.join("\n") + "\n";
}

/** Make sure min is not above max when settings change. */
export function clampLevels(
	min: number,
	max: number,
	changed: "min" | "max"
): { min: number; max: number } {
	if (min <= max) return { min, max };
	if (changed === "min") return { min, max: min };
	return { min: max, max };
}

function sanitiseLevel(value: unknown, fallback: number): number {
	if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6) {
		return value;
	}
	return fallback;
}

/** Turn stored data of unknown shape into valid settings. */
export function sanitiseSettings(data: unknown, defaults: TocDefaults): TocDefaults {
	const src: Record<string, unknown> =
		typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
	const min = sanitiseLevel(src.minLevel, defaults.minLevel);
	const max = sanitiseLevel(src.maxLevel, defaults.maxLevel);
	const fixed = clampLevels(min, max, "min");
	return {
		minLevel: fixed.min,
		maxLevel: fixed.max,
		title: typeof src.title === "string" ? src.title : defaults.title,
		numbered: typeof src.numbered === "boolean" ? src.numbered : defaults.numbered,
		collapse: typeof src.collapse === "boolean" ? src.collapse : defaults.collapse,
	};
}
