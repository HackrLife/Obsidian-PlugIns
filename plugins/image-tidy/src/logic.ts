export type Alignment = "left" | "center" | "right";
export type ToolbarMode = "hover" | "click";

export interface ImageTidySettings {
	presets: number[];
	defaultAlignment: Alignment;
	toolbarMode: ToolbarMode;
	wheelZoom: boolean;
	showCaption: boolean;
}

export const DEFAULT_SETTINGS: ImageTidySettings = {
	presets: [200, 400, 600, 800],
	defaultAlignment: "left",
	toolbarMode: "hover",
	wheelZoom: true,
	showCaption: true,
};

export interface ParsedImage {
	kind: "wiki" | "markdown";
	/** Start offset of the image syntax within the line. */
	start: number;
	/** End offset (exclusive) of the image syntax within the line. */
	end: number;
	/** The exact source text of the image, line.slice(start, end). */
	raw: string;
	/** True when the separators in the source are written as \| (table rows). */
	escaped: boolean;
	/** Link target without size, alignment or caption suffixes. */
	target: string;
	/** Display text portion that is not a size, alignment or caption. */
	alt: string;
	width: number | null;
	align: Alignment | null;
	/** Caption text stored in the link, or an empty string. */
	caption: string;
	remote: boolean;
}

interface PresetParseResult {
	presets: number[];
	invalid: string[];
}

interface AltInfo {
	width: number | null;
	align: Alignment | null;
	caption: string;
	alt: string;
}

export interface LocatedImage {
	line: number;
	image: ParsedImage;
}

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "bmp", "svg", "webp", "avif"];

/** Marker used inside the link text so a caption can be told apart from alt text. */
const CAPTION_MARK = "cap:";

/** True for any source that is not a file in the vault: web, data, blob or protocol-relative. */
export function isRemoteUrl(target: string): boolean {
	return /^(https?:|data:|blob:|\/\/)/i.test(target.trim());
}

function isImagePath(target: string): boolean {
	const clean = target.split("#")[0].split("?")[0];
	const dot = clean.lastIndexOf(".");
	if (dot < 0) return false;
	return IMAGE_EXTENSIONS.includes(clean.slice(dot + 1).toLowerCase());
}

function isValidPreset(value: number): boolean {
	return Number.isInteger(value) && value >= 20 && value <= 4000;
}

export function parsePresets(text: string): PresetParseResult {
	const presets: number[] = [];
	const invalid: string[] = [];
	const parts = text.split(/[,\n]/);
	for (const raw of parts) {
		const part = raw.trim();
		if (part === "") continue;
		if (!/^\d+$/.test(part)) {
			invalid.push(part);
			continue;
		}
		const value = parseInt(part, 10);
		if (!isValidPreset(value)) {
			invalid.push(part);
			continue;
		}
		if (!presets.includes(value)) presets.push(value);
	}
	presets.sort((a, b) => a - b);
	return { presets, invalid };
}

export function formatPresets(presets: number[]): string {
	return presets.join(", ");
}

/** Remove characters that would break the link syntax from caption text. */
function sanitizeCaption(text: string): string {
	return text
		.replace(/\s+/g, " ")
		.replace(/[|[\]\\]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Split link text on pipes. With escaped true the separator is a backslash pipe. */
function splitParts(text: string, escaped: boolean): string[] {
	if (!escaped) return text.split("|");
	return text.split(/\\\|/);
}

/** Join link parts with a pipe, or a backslash pipe inside a table row. */
function joinParts(parts: string[], escaped: boolean): string {
	return parts.join(escaped ? "\\|" : "|");
}

/** True when the text uses \| separators and has no bare pipe. */
function usesEscapedSeparators(text: string): boolean {
	if (!text.includes("\\|")) return false;
	return !/(^|[^\\])\|/.test(text);
}

interface Modifiers {
	width: number | null;
	align: Alignment | null;
	caption: string;
	alt: string[];
}

function parseModifiers(parts: string[], allowDigitAlt: boolean): Modifiers {
	let width: number | null = null;
	let align: Alignment | null = null;
	let caption = "";
	const alt: string[] = [];
	for (let i = 0; i < parts.length; i++) {
		const p = parts[i];
		const t = p.trim();
		const first = i === 0;
		// For markdown images the first segment is always the alt text, even
		// when it is a word such as "right" that is also an alignment token.
		const altSlot = allowDigitAlt && first && parts.length > 1;
		if (/^\d+$/.test(t)) {
			if (altSlot) {
				alt.push(p);
			} else {
				width = parseInt(t, 10);
			}
		} else if (/^\d+x\d+$/.test(t)) {
			width = parseInt(t.split("x")[0], 10);
		} else if (t === "left" || t === "right") {
			if (altSlot) alt.push(p);
			else align = t;
		} else if (t === "center" || t === "centre") {
			if (altSlot) alt.push(p);
			else align = "center";
		} else if (t.startsWith(CAPTION_MARK)) {
			caption = t.slice(CAPTION_MARK.length).trim();
		} else if (allowDigitAlt && !first && t === "") {
			// An empty trailing segment only marks the first segment as alt text.
			continue;
		} else {
			alt.push(p);
		}
	}
	return { width, align, caption, alt };
}

/** Read size, alignment and caption from the alt or link text Obsidian exposes on an embed. */
export function parseAltText(text: string): AltInfo {
	const escaped = usesEscapedSeparators(text);
	const mods = parseModifiers(splitParts(text, escaped), false);
	return { width: mods.width, align: mods.align, caption: mods.caption, alt: mods.alt.join("|") };
}

function decodeSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Read a markdown image target that may be wrapped in angle brackets or contain spaces and parentheses. */
function readMarkdownTarget(line: string, from: number): { target: string; end: number } | null {
	let i = from;
	while (i < line.length && line[i] === " ") i++;
	if (line[i] === "<") {
		const close = line.indexOf(">", i + 1);
		if (close < 0) return null;
		let j = close + 1;
		while (j < line.length && line[j] === " ") j++;
		if (line[j] !== ")") return null;
		return { target: line.slice(i + 1, close), end: j + 1 };
	}
	let depth = 0;
	let j = i;
	while (j < line.length) {
		const c = line[j];
		if (c === "(") depth++;
		else if (c === ")") {
			if (depth === 0) break;
			depth--;
		}
		j++;
	}
	if (j >= line.length) return null;
	return { target: line.slice(i, j).trim(), end: j + 1 };
}

/** Find every image embed in a single line of text. */
export function findImages(line: string): ParsedImage[] {
	const found: ParsedImage[] = [];
	const wiki = /!\[\[((?:[^\]\\]|\\.|\](?!\]))+?)\]\]/g;
	let m: RegExpExecArray | null;
	while ((m = wiki.exec(line)) !== null) {
		const inner = m[1];
		const escaped = usesEscapedSeparators(inner);
		const pieces = splitParts(inner, escaped);
		const target = pieces[0].trim();
		if (!isImagePath(target)) continue;
		const mods = parseModifiers(pieces.slice(1), false);
		found.push({
			kind: "wiki",
			start: m.index,
			end: m.index + m[0].length,
			raw: m[0],
			escaped,
			target,
			alt: mods.alt.join("|"),
			width: mods.width,
			align: mods.align,
			caption: mods.caption,
			remote: false,
		});
	}
	const mdStart = /!\[((?:[^\]\\]|\\.)*)\]\(/g;
	while ((m = mdStart.exec(line)) !== null) {
		const read = readMarkdownTarget(line, m.index + m[0].length);
		if (!read) continue;
		const remote = isRemoteUrl(read.target);
		if (!remote && !isImagePath(decodeSafe(read.target))) continue;
		const escaped = usesEscapedSeparators(m[1]);
		const mods = parseModifiers(splitParts(m[1], escaped), true);
		found.push({
			kind: "markdown",
			start: m.index,
			end: read.end,
			raw: line.slice(m.index, read.end),
			escaped,
			target: read.target,
			alt: mods.alt.join(escaped ? "\\|" : "|"),
			width: mods.width,
			align: mods.align,
			caption: mods.caption,
			remote,
		});
		mdStart.lastIndex = read.end;
	}
	found.sort((a, b) => a.start - b.start);
	return found;
}

/** Find the image under a cursor column, or the first image on the line. */
export function imageAtColumn(line: string, ch: number): ParsedImage | null {
	const images = findImages(line);
	if (images.length === 0) return null;
	for (const img of images) {
		if (ch >= img.start && ch <= img.end) return img;
	}
	return images[0];
}

function buildSegments(img: ParsedImage, width: number | null, align: Alignment | null, caption: string): string[] {
	const parts: string[] = [];
	if (img.alt) parts.push(img.alt);
	if (align) parts.push(align);
	if (width !== null) parts.push(String(width));
	const clean = sanitizeCaption(caption);
	if (clean !== "") parts.push(CAPTION_MARK + clean);
	return parts;
}

function formatTarget(img: ParsedImage): string {
	if (img.kind === "markdown" && /[\s()]/.test(img.target) && !img.target.startsWith("<")) {
		return "<" + img.target + ">";
	}
	return img.target;
}

/** True when alt text alone would be read back as a size or alignment. */
function altNeedsMarker(alt: string): boolean {
	const t = alt.trim();
	return /^\d+$/.test(t) || t === "left" || t === "right" || t === "center" || t === "centre";
}

/** Build the image syntax again with new width, alignment and caption. */
export function buildImage(
	img: ParsedImage,
	width: number | null,
	align: Alignment | null,
	caption: string = img.caption
): string {
	const segs = buildSegments(img, width, align, caption);
	if (img.kind === "wiki") {
		return "![[" + joinParts([img.target, ...segs], img.escaped) + "]]";
	}
	let text = joinParts(segs, img.escaped);
	// A numeric or alignment-word alt text must stay alt text. When it is the
	// only segment a trailing empty segment marks it as alt text.
	if (img.alt !== "" && altNeedsMarker(img.alt) && segs.length === 1) {
		text = joinParts([img.alt, ""], img.escaped);
	}
	return "![" + text + "](" + formatTarget(img) + ")";
}

/** Set or remove the caption. An empty caption removes it. */
export function withCaption(img: ParsedImage, text: string): string {
	return buildImage(img, img.width, img.align, sanitizeCaption(text));
}

export function nextPresetWidth(current: number | null, presets: number[]): number | null {
	if (presets.length === 0) return null;
	const sorted = [...presets].sort((a, b) => a - b);
	if (current === null) return sorted[0];
	for (const p of sorted) {
		if (p > current) return p;
	}
	return sorted[0];
}

/** Remove size, alignment and caption, keeping only the target and alt text. */
export function resetImage(img: ParsedImage): string {
	return buildImage(img, null, null, "");
}

/** Normalise a link target for comparison: decoded, no heading suffix, lower case. */
function normalizeTarget(target: string): string {
	return decodeSafe(target).split("#")[0].trim().toLowerCase();
}

/** True when a link target and a wanted target point at the same file name or path tail. */
function targetsMatch(target: string, wanted: string): boolean {
	const a = normalizeTarget(target);
	const b = normalizeTarget(wanted);
	if (a === "" || b === "") return false;
	return a === b || a.endsWith("/" + b) || b.endsWith("/" + a);
}

/** True when the text at the stored position is still the image text that was read. */
export function sourceStillMatches(line: string, image: ParsedImage): boolean {
	return line.slice(image.start, image.end) === image.raw;
}

/**
 * Pick the one image among candidates whose resolved path equals the wanted
 * path. The resolver returns the resolved file path for an image, or null when
 * it cannot be resolved. Returns null unless exactly one candidate matches.
 */
export function pickUniqueImage(
	images: ParsedImage[],
	wantedPath: string,
	resolve: (image: ParsedImage) => string | null
): ParsedImage | null {
	if (images.length === 0) return null;
	const matches = images.filter((i) => !i.remote && resolve(i) === wantedPath);
	return matches.length === 1 ? matches[0] : null;
}

/** Pick the one image whose target text matches, used when the file cannot be resolved. */
export function pickUniqueByTarget(images: ParsedImage[], wanted: string): ParsedImage | null {
	const matches = images.filter((i) => !i.remote && targetsMatch(i.target, wanted));
	return matches.length === 1 ? matches[0] : null;
}

/**
 * Pick the n-th image among those whose target text matches the wanted name.
 * Used for files that cannot be resolved, where the rendered order of the
 * placeholders matches the order in the source.
 */
export function pickByTargetOccurrence(images: ParsedImage[], wanted: string, occurrence: number): ParsedImage | null {
	const matches = images.filter((i) => !i.remote && targetsMatch(i.target, wanted));
	if (occurrence < 0 || occurrence >= matches.length) return null;
	return matches[occurrence];
}

/**
 * Report whether each line sits inside a fenced code block. A line that opens
 * or closes a fence counts as inside, so it never yields images.
 */
export function fenceStateAt(lines: string[]): boolean[] {
	const out: boolean[] = [];
	let marker: string | null = null;
	for (const line of lines) {
		const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
		if (marker === null) {
			if (m) {
				marker = m[1][0];
				out.push(true);
			} else {
				out.push(false);
			}
		} else {
			out.push(true);
			if (m && m[1][0] === marker && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) marker = null;
		}
	}
	return out;
}

/** Collect every image found in a list of lines, in order, with its line number. Fenced code is skipped. */
export function collectImages(lines: string[]): LocatedImage[] {
	const out: LocatedImage[] = [];
	const fenced = fenceStateAt(lines);
	for (let i = 0; i < lines.length; i++) {
		if (fenced[i]) continue;
		for (const image of findImages(lines[i])) out.push({ line: i, image });
	}
	return out;
}

/**
 * Pick the image a command should act on when there is no cursor, as in
 * reading view. A single image is used directly. With several images the
 * choice is the only one that is not remote, if exactly one such image exists.
 * Returns null when the choice is not clear.
 */
export function pickOnlyLocal(items: LocatedImage[]): LocatedImage | null {
	if (items.length === 1) return items[0];
	const local = items.filter((i) => !i.image.remote);
	return local.length === 1 ? local[0] : null;
}

/** True when every image in the list is remote and there is at least one. */
export function allRemote(items: LocatedImage[]): boolean {
	return items.length > 0 && items.every((i) => i.image.remote);
}

export function clampZoom(value: number, min = 0.2, max = 8): number {
	if (Number.isNaN(value)) return 1;
	return Math.min(max, Math.max(min, value));
}

export function sanitizeSettings(raw: unknown): ImageTidySettings {
	const out: ImageTidySettings = { ...DEFAULT_SETTINGS, presets: [...DEFAULT_SETTINGS.presets] };
	if (typeof raw !== "object" || raw === null) return out;
	const r = raw as Record<string, unknown>;
	if (Array.isArray(r.presets)) {
		const nums = r.presets.filter((x): x is number => typeof x === "number" && isValidPreset(x));
		if (nums.length > 0) out.presets = Array.from(new Set(nums)).sort((a, b) => a - b);
	}
	if (r.defaultAlignment === "left" || r.defaultAlignment === "center" || r.defaultAlignment === "right") {
		out.defaultAlignment = r.defaultAlignment;
	}
	if (r.toolbarMode === "hover" || r.toolbarMode === "click") out.toolbarMode = r.toolbarMode;
	if (typeof r.wheelZoom === "boolean") out.wheelZoom = r.wheelZoom;
	if (typeof r.showCaption === "boolean") out.showCaption = r.showCaption;
	return out;
}
