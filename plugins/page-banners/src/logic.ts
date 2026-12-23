export const IMAGE_EXTENSIONS: string[] = [
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"svg",
	"bmp",
	"avif",
];

export const MIN_HEIGHT = 80;
export const MAX_HEIGHT = 400;
export const POSITION_STEP = 5;

export type BannerValueKind = "empty" | "url" | "path";

export interface ParsedBannerValue {
	kind: BannerValueKind;
	path: string;
	/** True when the path came from a wikilink, where "#" may start a heading part. */
	fromWikilink: boolean;
}

export interface BannerSettings {
	height: number;
	defaultPosition: number;
	showInEditing: boolean;
	showInReading: boolean;
	rounded: boolean;
}

export const DEFAULT_BANNER_SETTINGS: BannerSettings = {
	height: 200,
	defaultPosition: 50,
	showInEditing: true,
	showInReading: true,
	rounded: true,
};

export function clamp(value: number, min: number, max: number): number {
	if (Number.isNaN(value)) {
		return min;
	}
	return Math.min(max, Math.max(min, value));
}

export function clampPosition(value: number): number {
	return Math.round(clamp(value, 0, 100));
}

export function clampHeight(value: number): number {
	return Math.round(clamp(value, MIN_HEIGHT, MAX_HEIGHT));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Builds valid settings from stored data, ignoring anything of the wrong type. */
export function parseSettings(raw: unknown): BannerSettings {
	const out: BannerSettings = { ...DEFAULT_BANNER_SETTINGS };
	if (!isRecord(raw)) {
		return out;
	}
	if (typeof raw.height === "number" && Number.isFinite(raw.height)) {
		out.height = clampHeight(raw.height);
	}
	if (typeof raw.defaultPosition === "number" && Number.isFinite(raw.defaultPosition)) {
		out.defaultPosition = clampPosition(raw.defaultPosition);
	}
	if (typeof raw.showInEditing === "boolean") {
		out.showInEditing = raw.showInEditing;
	}
	if (typeof raw.showInReading === "boolean") {
		out.showInReading = raw.showInReading;
	}
	if (typeof raw.rounded === "boolean") {
		out.rounded = raw.rounded;
	}
	return out;
}

export function isWebAddress(value: string): boolean {
	const trimmed = value.trim();
	return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^www\./i.test(trimmed) || /^data:/i.test(trimmed);
}

/**
 * YAML reads an unquoted `[[a.jpg]]` as a list inside a list. Turns such a
 * value back into the link text it was written as, or returns null.
 */
function flattenNestedLink(raw: unknown): string | null {
	let value: unknown = raw;
	let depth = 0;
	while (Array.isArray(value) && value.length === 1) {
		value = value[0];
		depth++;
	}
	if (depth >= 2 && typeof value === "string") {
		return "[[" + value + "]]";
	}
	return null;
}

/**
 * Reads a banner frontmatter value. Accepts plain paths, wikilinks
 * ("[[image.jpg]]", "[[image.jpg|alias]]", "[[folder/image.jpg#x]]"), markdown
 * image or link syntax ("![](image.jpg)") and the nested list that YAML makes
 * from an unquoted `[[image.jpg]]`.
 *
 * A "#" is kept in plain paths and markdown targets, because it can be part of
 * a file name. In wikilinks the full text is kept too; use stripHeadingPart
 * when the full text does not match a file.
 */
export function parseBannerValue(raw: unknown): ParsedBannerValue {
	const flat = flattenNestedLink(raw);
	const source: unknown = flat !== null ? flat : raw;
	if (typeof source !== "string") {
		return { kind: "empty", path: "", fromWikilink: false };
	}
	let value = source.trim();
	if (value === "") {
		return { kind: "empty", path: "", fromWikilink: false };
	}
	if (isWebAddress(value)) {
		return { kind: "url", path: value, fromWikilink: false };
	}

	let fromWikilink = false;
	const wiki = /^!?\[\[([^\]]*)\]\]$/.exec(value);
	if (wiki) {
		fromWikilink = true;
		value = wiki[1];
		const pipe = value.indexOf("|");
		if (pipe >= 0) {
			value = value.slice(0, pipe);
		}
	} else {
		const md = /^!?\[[^\]]*\]\(([^)]*)\)$/.exec(value);
		if (md) {
			value = md[1].trim();
			if (value.startsWith("<") && value.endsWith(">")) {
				value = value.slice(1, -1);
			}
			try {
				value = decodeURIComponent(value);
			} catch {
				// keep the value as typed
			}
		}
	}

	value = value.trim();
	if (value === "") {
		return { kind: "empty", path: "", fromWikilink };
	}
	if (isWebAddress(value)) {
		return { kind: "url", path: value, fromWikilink };
	}
	return { kind: "path", path: value, fromWikilink };
}

/** Removes a trailing "#heading" part. Used only for wikilinks that did not match a file. */
export function stripHeadingPart(path: string): string {
	const hash = path.indexOf("#");
	return (hash >= 0 ? path.slice(0, hash) : path).trim();
}

/** Link paths to try for a parsed value, most exact first. */
export function candidatePaths(parsed: ParsedBannerValue): string[] {
	if (parsed.kind !== "path") {
		return [];
	}
	const out = [parsed.path];
	if (parsed.fromWikilink) {
		const stripped = stripHeadingPart(parsed.path);
		if (stripped !== "" && stripped !== parsed.path) {
			out.push(stripped);
		}
	}
	return out;
}

export function formatBannerLink(fileName: string): string {
	return "[[" + fileName + "]]";
}

export function getExtension(path: string): string {
	const name = baseName(path);
	const dot = name.lastIndexOf(".");
	if (dot <= 0 || dot === name.length - 1) {
		return "";
	}
	return name.slice(dot + 1).toLowerCase();
}

export function baseName(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash >= 0 ? path.slice(slash + 1) : path;
}

export function isImagePath(path: string): boolean {
	return IMAGE_EXTENSIONS.includes(getExtension(path));
}

export function filterImagePaths(paths: string[], query: string): string[] {
	const q = query.trim().toLowerCase();
	return paths
		.filter((p) => isImagePath(p))
		.filter((p) => q === "" || p.toLowerCase().includes(q))
		.sort((a, b) => a.localeCompare(b));
}

/** Converts a pointer drag into a new vertical position in percent. */
export function positionFromDrag(
	startPosition: number,
	startY: number,
	currentY: number,
	travel: number
): number {
	if (travel <= 0) {
		return clampPosition(startPosition);
	}
	// Dragging down moves the image down, which reveals the upper part.
	const delta = ((currentY - startY) / travel) * 100;
	return clampPosition(startPosition - delta);
}

export function stepPosition(current: number, direction: 1 | -1): number {
	return clampPosition(current + direction * POSITION_STEP);
}

export function readPosition(raw: unknown, fallback: number): number {
	if (typeof raw === "number" && Number.isFinite(raw)) {
		return clampPosition(raw);
	}
	if (typeof raw === "string" && raw.trim() !== "") {
		const n = Number(raw.trim().replace(/%$/, ""));
		if (Number.isFinite(n)) {
			return clampPosition(n);
		}
	}
	return clampPosition(fallback);
}

export interface FrontmatterRange {
	start: number;
	end: number;
}

/** Returns the line break style used by a text. */
export function detectEol(text: string): "\r\n" | "\n" {
	return text.includes("\r\n") ? "\r\n" : "\n";
}

function splitLines(text: string): string[] {
	return text.split(/\r?\n/);
}

/**
 * Finds the frontmatter block. Returns the line index of the opening
 * and closing delimiters, or null when there is none.
 */
export function findFrontmatter(lines: string[]): FrontmatterRange | null {
	if (lines.length === 0 || lines[0].trim() !== "---") {
		return null;
	}
	for (let i = 1; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "---" || t === "...") {
			return { start: 0, end: i };
		}
	}
	return null;
}

function keyOfLine(line: string): string | null {
	const m = /^([A-Za-z0-9_-]+)\s*:/.exec(line);
	return m ? m[1] : null;
}

function lastLineOfEntry(lines: string[], from: number, end: number): number {
	let last = from;
	while (
		last + 1 < end &&
		/^(\s+|-\s)/.test(lines[last + 1]) &&
		lines[last + 1].trim() !== ""
	) {
		last++;
	}
	return last;
}

/** Sets or replaces a top-level key in the frontmatter of a note. Keeps the note's line endings. */
export function setFrontmatterKey(text: string, key: string, value: string): string {
	const eol = detectEol(text);
	const lines = splitLines(text);
	const range = findFrontmatter(lines);
	const newLine = key + ": " + value;
	if (!range) {
		return ["---", newLine, "---", ...lines].join(eol);
	}
	for (let i = range.start + 1; i < range.end; i++) {
		if (keyOfLine(lines[i]) === key) {
			const last = lastLineOfEntry(lines, i, range.end);
			lines.splice(i, last - i + 1, newLine);
			return lines.join(eol);
		}
	}
	lines.splice(range.end, 0, newLine);
	return lines.join(eol);
}

/** Removes top-level keys from the frontmatter. Drops the block when it ends up empty. */
export function removeFrontmatterKeys(text: string, keys: string[]): string {
	const eol = detectEol(text);
	const lines = splitLines(text);
	const range = findFrontmatter(lines);
	if (!range) {
		return text;
	}
	let end = range.end;
	let i = range.start + 1;
	while (i < end) {
		const k = keyOfLine(lines[i]);
		if (k !== null && keys.includes(k)) {
			const last = lastLineOfEntry(lines, i, end);
			const count = last - i + 1;
			lines.splice(i, count);
			end -= count;
		} else {
			i++;
		}
	}
	if (end === range.start + 1) {
		lines.splice(range.start, 2);
	}
	return lines.join(eol);
}

export function readFrontmatterKey(text: string, key: string): string | null {
	const lines = splitLines(text);
	const range = findFrontmatter(lines);
	if (!range) {
		return null;
	}
	for (let i = range.start + 1; i < range.end; i++) {
		if (keyOfLine(lines[i]) === key) {
			let v = lines[i].slice(lines[i].indexOf(":") + 1).trim();
			if (
				v.length >= 2 &&
				((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
			) {
				v = v.slice(1, -1);
			}
			return v;
		}
	}
	return null;
}

/** Quotes a banner link so it stays a plain string in YAML. */
export function bannerFrontmatterValue(fileName: string): string {
	return '"' + formatBannerLink(fileName) + '"';
}

export function positionLabel(position: number): string {
	return "Drag to reposition \u00b7 " + clampPosition(position) + "%";
}

export function missingMessage(path: string): string {
	const name = baseName(path);
	const hint = getExtension(name) === "" ? " Add the file extension, for example " + name + ".jpg." : "";
	return "Banner image not found: " + name + "." + hint;
}

export const URL_NOTICE = "Only images inside your vault can be used.";
export const NO_IMAGES_MESSAGE = "No images found in this vault.";
