import {
	App,
	Editor,
	MarkdownFileInfo,
	MarkdownPostProcessorContext,
	MarkdownView,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
	TFile,
} from "obsidian";
import type { EditorView } from "@codemirror/view";
import {
	Alignment,
	DEFAULT_SETTINGS,
	ImageTidySettings,
	LocatedImage,
	ParsedImage,
	allRemote,
	buildImage,
	clampZoom,
	collectImages,
	fenceStateAt,
	findImages,
	formatPresets,
	imageAtColumn,
	isRemoteUrl,
	nextPresetWidth,
	parseAltText,
	parsePresets,
	pickByTargetOccurrence,
	pickOnlyLocal,
	pickUniqueByTarget,
	pickUniqueImage,
	resetImage,
	sanitizeSettings,
	sourceStillMatches,
	withCaption,
} from "./logic";

const MSG_NO_IMAGE = "No image at the cursor.";
const MSG_REMOTE = "Image Tidy works with images in your vault only.";
const MSG_MISSING = "This image file can't be found.";
const MSG_MISSING_RESET = "This image file can't be found. Use Reset image at cursor to original to clean up the link.";
const MSG_SEVERAL = "Several images in this note. Point at one image first.";
const NOTE_AREA = ".markdown-source-view, .markdown-preview-view, .markdown-rendered";
const EMBED_BLOCK = ".markdown-embed";
const PLACEHOLDER = ".internal-embed.file-embed, .internal-embed.mod-empty, .mod-empty, .internal-embed";
const IMAGE_FILE = /\.(png|jpe?g|gif|bmp|svg|webp|avif)$/i;
const DECORATION_ATTRS = [
	"data-image-tidy-align",
	"data-image-tidy-caption",
	"data-image-tidy-caption-align",
];
/** Upper bound of images handled in one decoration pass. */
const MAX_DECORATED = 400;
/** How long a tap or point stays the target of a reading view command. */
const POINT_TTL_MS = 8000;

type Located = LocatedImage;

interface ToolbarContext {
	editor: Editor;
	view: MarkdownView;
	loc: Located;
}

type ImageHost = HTMLImageElement | HTMLElement;

export default class ImageTidyPlugin extends Plugin {
	settings: ImageTidySettings = { ...DEFAULT_SETTINGS, presets: [...DEFAULT_SETTINGS.presets] };
	private toolbarEl: HTMLElement | null = null;
	private activeHost: ImageHost | null = null;
	private hideTimer: number | null = null;
	private decorateTimer: number | null = null;
	private observer: MutationObserver | null = null;
	private observed = new WeakSet<HTMLElement>();
	private lastHover: EventTarget | null = null;
	/** Map from resource URL (without query) to file, rebuilt only when the vault changes. */
	private resourceMap: Map<string, TFile> | null = null;
	/** Source line range and path recorded by the reading view post processor. */
	private sections = new WeakMap<HTMLElement, { path: string; lineStart: number; lineEnd: number }>();
	/** Image most recently pointed at or tapped, used by reading view commands. */
	private pointed: { host: ImageHost; at: number } | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addCommand({
			id: "zoom-image",
			name: "Zoom image at cursor",
			editorCallback: (e, v) => this.cmdZoom(e, v),
		});
		this.addCommand({
			id: "next-size",
			name: "Resize image at cursor to next preset",
			editorCallback: (e, v) => this.cmdNextSize(e, v),
		});
		this.addCommand({
			id: "align-left",
			name: "Align image at cursor left",
			editorCallback: (e, v) => this.cmdAlign(e, v, "left"),
		});
		this.addCommand({
			id: "align-center",
			name: "Align image at cursor centre",
			editorCallback: (e, v) => this.cmdAlign(e, v, "center"),
		});
		this.addCommand({
			id: "align-right",
			name: "Align image at cursor right",
			editorCallback: (e, v) => this.cmdAlign(e, v, "right"),
		});
		this.addCommand({
			id: "edit-caption",
			name: "Edit caption of image at cursor",
			editorCallback: (e, v) => this.cmdCaption(e, v),
		});
		this.addCommand({
			id: "reset-image",
			name: "Reset image at cursor to original",
			editorCallback: (e, v) => this.cmdReset(e, v),
		});

		this.addSettingTab(new ImageTidySettingTab(this.app, this));

		this.registerMarkdownPostProcessor((el, ctx) => this.recordSection(el, ctx));

		// Hover handling is throttled to one check per frame and skips repeats on the same element.
		let pending = false;
		this.registerDomEvent(document, "mouseover", (evt: MouseEvent) => {
			if (this.settings.toolbarMode !== "hover") return;
			const target = evt.target;
			if (target === this.lastHover || pending) return;
			pending = true;
			window.requestAnimationFrame(() => {
				pending = false;
				this.lastHover = target;
				const host = this.hostFromTarget(target);
				if (host) this.showToolbar(host);
			});
		});
		this.registerDomEvent(document, "mouseout", (evt: MouseEvent) => {
			const related = evt.relatedTarget;
			// Leaving the image ends its role as the target of reading view commands.
			if (this.pointed && evt.target instanceof Node && this.pointed.host.contains(evt.target)) {
				if (!(related instanceof Node && (this.pointed.host.contains(related) || this.toolbarEl?.contains(related)))) {
					this.pointed = null;
				}
			}
			if (this.settings.toolbarMode !== "hover") return;
			if (!this.toolbarEl) return;
			if (related instanceof Node && this.toolbarEl.contains(related)) return;
			if (related instanceof Node && this.activeHost && this.activeHost.contains(related)) return;
			this.scheduleHide();
		});
		this.registerDomEvent(document, "pointerdown", (evt: PointerEvent) => {
			const target = evt.target;
			if (!(target instanceof Node)) return;
			if (this.toolbarEl && this.toolbarEl.contains(target)) return;
			const host = this.hostFromTarget(target);
			if (!host) {
				this.pointed = null;
				this.hideToolbar();
				return;
			}
			if (this.settings.toolbarMode === "click" || evt.pointerType === "touch") {
				if (this.activeHost === host && this.toolbarEl) this.hideToolbar();
				else this.showToolbar(host);
			}
		});
		this.registerDomEvent(document, "keydown", (evt: KeyboardEvent) => {
			if (evt.key === "Escape") this.hideToolbar();
		});
		// Keep the toolbar attached to its image while the note scrolls or resizes.
		let framePending = false;
		const follow = (): void => {
			if (framePending || !this.toolbarEl) return;
			framePending = true;
			window.requestAnimationFrame(() => {
				framePending = false;
				this.repositionToolbar();
			});
		};
		this.registerDomEvent(window, "scroll", follow, true);
		this.registerDomEvent(window, "resize", follow);

		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.onLayoutChanged()));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.onLayoutChanged()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.onLayoutChanged()));
		this.registerEvent(this.app.workspace.on("editor-change", () => this.scheduleDecorate()));
		this.registerEvent(this.app.vault.on("create", () => this.invalidateResources()));
		this.registerEvent(this.app.vault.on("delete", () => this.invalidateResources()));
		this.registerEvent(this.app.vault.on("rename", () => this.invalidateResources()));

		this.app.workspace.onLayoutReady(() => {
			this.startObserver();
			this.scheduleDecorate();
		});
	}

	onunload(): void {
		this.hideToolbar();
		this.pointed = null;
		this.lastHover = null;
		if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
		if (this.decorateTimer !== null) window.clearTimeout(this.decorateTimer);
		this.observer?.disconnect();
		this.observer = null;
		this.clearDecorations();
	}

	async loadSettings(): Promise<void> {
		let saved: unknown = null;
		try {
			saved = await this.loadData();
		} catch {
			saved = null;
		}
		this.settings = sanitizeSettings(saved);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.scheduleDecorate();
	}

	private onLayoutChanged(): void {
		this.hideToolbar();
		this.pointed = null;
		this.startObserver();
		this.scheduleDecorate();
	}

	private invalidateResources(): void {
		this.resourceMap = null;
	}

	// ---------- reading view source lines ----------

	private recordSection(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
		const info = ctx.getSectionInfo(el);
		if (!info) return;
		this.sections.set(el, { path: ctx.sourcePath, lineStart: info.lineStart, lineEnd: info.lineEnd });
	}

	private findSection(host: HTMLElement): { path: string; lineStart: number; lineEnd: number } | null {
		let node: HTMLElement | null = host;
		while (node) {
			const found = this.sections.get(node);
			if (found) return found;
			node = node.parentElement;
		}
		return null;
	}

	// ---------- display: alignment and captions ----------

	/** Watch note areas so images that render later are decorated too. One observer serves every leaf. */
	private startObserver(): void {
		if (!this.observer) this.observer = new MutationObserver(() => this.scheduleDecorate());
		const observer = this.observer;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) return;
			const el = leaf.view.containerEl;
			if (this.observed.has(el)) return;
			this.observed.add(el);
			observer.observe(el, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ["alt", "src", "width"],
			});
		});
	}

	private scheduleDecorate(): void {
		if (this.decorateTimer !== null) window.clearTimeout(this.decorateTimer);
		this.decorateTimer = window.setTimeout(() => {
			this.decorateTimer = null;
			this.decorateAll();
		}, 80);
	}

	private clearDecorations(): void {
		const selector = DECORATION_ATTRS.map((a) => "[" + a + "]").join(", ");
		document.querySelectorAll<HTMLElement>(selector + ", .image-tidy-aligned, .image-tidy-captioned, .image-tidy-caption-line").forEach((el) => {
			for (const attr of DECORATION_ATTRS) el.removeAttribute(attr);
			el.removeClass("image-tidy-aligned");
			el.removeClass("image-tidy-captioned");
			if (el.hasClass("image-tidy-caption-line")) el.remove();
		});
	}

	private decorateAll(): void {
		let budget = MAX_DECORATED;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (budget <= 0) return;
			if (leaf.view instanceof MarkdownView) budget = this.decorateView(leaf.view, budget);
		});
		// Drop the changes made by this pass so they do not trigger another one.
		this.observer?.takeRecords();
	}

	private decorateView(view: MarkdownView, budget: number): number {
		const imgs = view.containerEl.querySelectorAll<HTMLImageElement>(
			".markdown-source-view img, .markdown-preview-view img, .markdown-rendered img"
		);
		let left = budget;
		for (const img of Array.from(imgs)) {
			if (left <= 0) break;
			this.decorateImage(img);
			left--;
		}
		return left;
	}

	/** Set an attribute only when its value differs. */
	private setAttr(el: HTMLElement, name: string, value: string | null): void {
		const current = el.getAttribute(name);
		if (value === null) {
			if (current !== null) el.removeAttribute(name);
		} else if (current !== value) {
			el.setAttribute(name, value);
		}
	}

	private setClass(el: HTMLElement, name: string, on: boolean): void {
		if (el.hasClass(name) !== on) {
			if (on) el.addClass(name);
			else el.removeClass(name);
		}
	}

	/**
	 * Keep a caption line in step with an image. The line is a sibling placed
	 * right after the image, so it renders for plain images too, where a
	 * pseudo element would not. Nothing is added when there is no caption.
	 * In the editor a line is only added next to an image that sits inside an
	 * embed, because the editor manages the other nodes in its own content.
	 */
	private syncCaptionLine(img: HTMLImageElement, text: string | null, align: Alignment | null): void {
		const next = img.nextElementSibling;
		let line: HTMLElement | null =
			next instanceof HTMLElement && next.hasClass("image-tidy-caption-line") ? next : null;
		const bareInEditor = img.closest(".cm-content") !== null && img.closest(".internal-embed") === null;
		if (text === null || bareInEditor) {
			if (line) line.remove();
			return;
		}
		if (!line) {
			line = createDiv({ cls: "image-tidy-caption-line" });
			img.after(line);
		}
		if (line.textContent !== text) line.setText(text);
		this.setAttr(line, "data-image-tidy-caption-align", align);
	}

	/** Read the link text Obsidian keeps on the embed and mark the image. */
	private decorateImage(img: HTMLImageElement): void {
		const src = img.getAttribute("src") ?? "";
		if (isRemoteUrl(src)) return;

		const embed = img.closest<HTMLElement>(".internal-embed");
		const raw = embed?.getAttribute("alt") ?? img.getAttribute("alt") ?? "";
		const info = parseAltText(raw);

		// Only images that carry a token of their own are touched.
		const touched = info.align !== null || info.width !== null || info.caption !== "";
		const align: Alignment | null = info.align ?? (touched ? this.settings.defaultAlignment : null);

		// Alignment is set on the image itself so a table cell or callout is left alone.
		this.setAttr(img, "data-image-tidy-align", align);
		this.setClass(img, "image-tidy-aligned", align !== null);

		// A caption is drawn only for images that are not inside a table cell or a callout.
		const inside = img.closest("td, th, .callout") !== null;
		const caption = this.settings.showCaption && info.caption !== "" && !inside ? info.caption : null;
		this.setAttr(img, "data-image-tidy-caption", caption);
		this.setClass(img, "image-tidy-captioned", caption !== null);
		this.syncCaptionLine(img, caption, align);
	}

	// ---------- locating images ----------

	private isReading(view: MarkdownView): boolean {
		return view.getMode() === "preview";
	}

	/** Lines of the editor that are inside fenced code blocks hold no images. */
	private noteLines(editor: Editor): string[] {
		const lines: string[] = [];
		for (let i = 0; i < editor.lineCount(); i++) lines.push(editor.getLine(i));
		return lines;
	}

	private locateAtCursor(editor: Editor): Located | null {
		const cursor = editor.getCursor();
		const fenced = fenceStateAt(this.noteLines(editor));
		if (fenced[cursor.line]) return null;
		const image = imageAtColumn(editor.getLine(cursor.line), cursor.ch);
		if (!image) return null;
		return { line: cursor.line, image };
	}

	/**
	 * In reading view there is no cursor. The image the user is pointing at, or
	 * tapped a moment ago, is used when it can be matched to the note text.
	 * Otherwise a single image is used directly, or the only local image.
	 */
	private locateInReadingMode(editor: Editor, view: MarkdownView): { loc: Located | null; reason: "none" | "remote" | "several" | "ok" } {
		const all = collectImages(this.noteLines(editor));
		if (all.length === 0) return { loc: null, reason: "none" };
		const picked = this.pointedImage(view);
		if (picked) return { loc: picked, reason: "ok" };
		const only = pickOnlyLocal(all);
		if (only) return { loc: only, reason: "ok" };
		if (allRemote(all)) return { loc: null, reason: "remote" };
		return { loc: null, reason: "several" };
	}

	/** The image the user is pointing at, or tapped within a short time, when it can be matched to the source. */
	private pointedImage(view: MarkdownView): Located | null {
		const p = this.pointed;
		if (!p) return null;
		if (Date.now() - p.at > POINT_TTL_MS) {
			this.pointed = null;
			return null;
		}
		if (!p.host.isConnected || !view.containerEl.contains(p.host)) return null;
		const ctx = this.locateFromElement(p.host);
		return ctx ? ctx.loc : null;
	}

	private resolveFile(image: ParsedImage, sourcePath: string): TFile | null {
		let target = image.target;
		try {
			target = decodeURIComponent(target);
		} catch {
			// keep raw target
		}
		target = target.split("#")[0].split("|")[0].trim();
		return this.app.metadataCache.getFirstLinkpathDest(target, sourcePath);
	}

	/** Returns the located image if it can be edited, otherwise shows a notice. */
	private prepare(editor: Editor, view: MarkdownView): { loc: Located; file: TFile | null } | null {
		let loc: Located | null;
		if (this.isReading(view)) {
			const found = this.locateInReadingMode(editor, view);
			loc = found.loc;
			if (!loc) {
				if (found.reason === "remote") new Notice(MSG_REMOTE);
				else if (found.reason === "several") new Notice(MSG_SEVERAL);
				else new Notice(MSG_NO_IMAGE);
				return null;
			}
		} else {
			loc = this.locateAtCursor(editor);
			if (!loc) {
				new Notice(MSG_NO_IMAGE);
				return null;
			}
		}
		if (loc.image.remote) {
			new Notice(MSG_REMOTE);
			return null;
		}
		const file = this.resolveFile(loc.image, view.file?.path ?? "");
		return { loc, file };
	}

	/** Replace the image text, but only if the line still holds what was read. */
	private replaceImage(editor: Editor, loc: Located, text: string): boolean {
		if (loc.line >= editor.lineCount()) return false;
		const line = editor.getLine(loc.line);
		if (!sourceStillMatches(line, loc.image)) return false;
		editor.replaceRange(text, { line: loc.line, ch: loc.image.start }, { line: loc.line, ch: loc.image.end });
		return true;
	}

	// ---------- commands ----------

	/** Narrow the view passed to an editor command to a note view. */
	private asNoteView(view: MarkdownView | MarkdownFileInfo): MarkdownView | null {
		if (view instanceof MarkdownView) return view;
		return this.app.workspace.getActiveViewOfType(MarkdownView);
	}

	private cmdZoom(editor: Editor, info: MarkdownView | MarkdownFileInfo): void {
		const view = this.asNoteView(info);
		if (!view) return;
		const p = this.prepare(editor, view);
		if (!p) return;
		if (!p.file) {
			new Notice(MSG_MISSING_RESET);
			return;
		}
		this.openViewer(p.file);
	}

	private cmdNextSize(editor: Editor, info: MarkdownView | MarkdownFileInfo): void {
		const view = this.asNoteView(info);
		if (!view) return;
		const p = this.prepare(editor, view);
		if (!p) return;
		if (!p.file) {
			new Notice(MSG_MISSING_RESET);
			return;
		}
		const width = nextPresetWidth(p.loc.image.width, this.settings.presets);
		if (width === null) return;
		this.replaceImage(editor, p.loc, buildImage(p.loc.image, width, p.loc.image.align));
	}

	private cmdAlign(editor: Editor, info: MarkdownView | MarkdownFileInfo, align: Alignment): void {
		const view = this.asNoteView(info);
		if (!view) return;
		const p = this.prepare(editor, view);
		if (!p) return;
		if (!p.file) {
			new Notice(MSG_MISSING_RESET);
			return;
		}
		this.replaceImage(editor, p.loc, buildImage(p.loc.image, p.loc.image.width, align));
	}

	private cmdCaption(editor: Editor, info: MarkdownView | MarkdownFileInfo): void {
		const view = this.asNoteView(info);
		if (!view) return;
		const p = this.prepare(editor, view);
		if (!p) return;
		if (!p.file) {
			new Notice(MSG_MISSING_RESET);
			return;
		}
		this.promptCaption(editor, p.loc);
	}

	private cmdReset(editor: Editor, info: MarkdownView | MarkdownFileInfo): void {
		const view = this.asNoteView(info);
		if (!view) return;
		const p = this.prepare(editor, view);
		if (!p) return;
		if (!p.file) new Notice(MSG_MISSING);
		this.replaceImage(editor, p.loc, resetImage(p.loc.image));
	}

	private promptCaption(editor: Editor, loc: Located): void {
		new CaptionModal(this.app, loc.image.caption, (text) => {
			const done = this.replaceImage(editor, loc, withCaption(loc.image, text));
			if (!done) {
				new Notice(MSG_NO_IMAGE);
				return;
			}
			new Notice(text.trim() === "" ? "Caption removed" : "Caption saved");
		}).open();
	}

	// ---------- toolbar ----------

	/** True for an image element whose file did not load. */
	private isBrokenImage(img: HTMLImageElement): boolean {
		return img.complete && img.naturalWidth === 0 && img.getAttribute("src") !== null && img.getAttribute("src") !== "";
	}

	/** Map a pointer target to the image, or the missing file placeholder, it belongs to. */
	private hostFromTarget(target: EventTarget | null): ImageHost | null {
		if (!(target instanceof HTMLElement)) return null;
		if (!target.closest(NOTE_AREA)) return null;
		if (target.closest(".image-tidy-toolbar, .image-tidy-viewer")) return null;
		// Text of an embedded note lives in another file.
		if (target.closest(EMBED_BLOCK)) return null;
		if (target instanceof HTMLImageElement) {
			const src = target.getAttribute("src") ?? "";
			if (isRemoteUrl(src)) return null;
			this.markPointed(target);
			return target;
		}
		const placeholder = target.closest<HTMLElement>(PLACEHOLDER);
		if (placeholder && placeholder.closest(NOTE_AREA)) {
			const inner = placeholder.querySelector("img");
			if (inner instanceof HTMLImageElement) {
				// A broken image inside an embed counts as a missing file placeholder.
				if (!this.isBrokenImage(inner)) return null;
			}
			// Only a placeholder for an image counts: its link must name an image file.
			const link = (placeholder.getAttribute("src") ?? "").split("|")[0].split("#")[0].trim();
			if (link === "" || isRemoteUrl(link)) return null;
			if (!IMAGE_FILE.test(link)) return null;
			this.markPointed(placeholder);
			return placeholder;
		}
		return null;
	}

	private markPointed(host: ImageHost): void {
		this.pointed = { host, at: Date.now() };
	}

	private scheduleHide(): void {
		if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
		this.hideTimer = window.setTimeout(() => this.hideToolbar(), 500);
	}

	private cancelHide(): void {
		if (this.hideTimer !== null) {
			window.clearTimeout(this.hideTimer);
			this.hideTimer = null;
		}
	}

	private hideToolbar(): void {
		this.cancelHide();
		if (this.toolbarEl) {
			this.toolbarEl.remove();
			this.toolbarEl = null;
		}
		this.activeHost = null;
	}

	private repositionToolbar(): void {
		if (!this.toolbarEl || !this.activeHost) return;
		// Hide once the image has scrolled out of view, otherwise follow it.
		const rect = this.activeHost.getBoundingClientRect();
		if (rect.bottom < 0 || rect.top > window.innerHeight) {
			this.hideToolbar();
			return;
		}
		this.positionToolbar(this.toolbarEl, this.activeHost);
	}

	/** Map from resource URL to file, built once and rebuilt after the vault changes. */
	private getResourceMap(): Map<string, TFile> {
		if (this.resourceMap) return this.resourceMap;
		const map = new Map<string, TFile>();
		for (const file of this.app.vault.getFiles()) {
			map.set(this.app.vault.getResourcePath(file).split("?")[0], file);
		}
		this.resourceMap = map;
		return map;
	}

	/** The link name of an embed, taken from its src, falling back to its alt or text. */
	private embedName(host: ImageHost): string {
		const embed = host.closest(".internal-embed");
		const fromSrc = (embed?.getAttribute("src") ?? "").split("|")[0].split("#")[0].trim();
		if (fromSrc !== "") return fromSrc;
		const fromAlt = (embed?.getAttribute("alt") ?? "").split("|")[0].trim();
		if (IMAGE_FILE.test(fromAlt)) return fromAlt;
		const fromText = (host.textContent ?? "").trim();
		if (IMAGE_FILE.test(fromText)) return fromText;
		return "";
	}

	/** The resolved vault path of an image element, or the name its embed uses. */
	private wantedPathOf(host: ImageHost, view: MarkdownView): { path: string | null; name: string } {
		const name = this.embedName(host);
		if (name !== "") {
			const file = this.app.metadataCache.getFirstLinkpathDest(name, view.file?.path ?? "");
			return { path: file ? file.path : null, name };
		}
		const src = host instanceof HTMLImageElement ? (host.getAttribute("src") ?? "") : "";
		if (src !== "") {
			const file = this.getResourceMap().get(src.split("?")[0]);
			if (file) return { path: file.path, name: file.name };
		}
		return { path: null, name: "" };
	}

	/** Position of an image among the images in the same block that point at the same file. */
	private occurrenceOf(host: ImageHost, block: HTMLElement, view: MarkdownView, path: string): number {
		const all = Array.from(block.querySelectorAll<HTMLElement>("img, .internal-embed"));
		let index = 0;
		for (const el of all) {
			if (el.tagName === "IMG" && el.closest(".internal-embed")) continue;
			const w = this.wantedPathOf(el, view);
			if (w.path !== path) continue;
			if (el === host || el.contains(host) || host.contains(el)) return index;
			index++;
		}
		return -1;
	}

	/** Position of a missing image among the placeholders in a block that use the same name. */
	private missingOccurrenceOf(host: ImageHost, block: HTMLElement, view: MarkdownView, name: string): number {
		const all = Array.from(block.querySelectorAll<HTMLElement>(".internal-embed, img"));
		let index = 0;
		for (const el of all) {
			if (el.tagName === "IMG" && el.closest(".internal-embed")) continue;
			const w = this.wantedPathOf(el, view);
			if (w.path !== null || w.name.toLowerCase() !== name.toLowerCase()) continue;
			if (el === host || el.contains(host) || host.contains(el)) return index;
			index++;
		}
		return -1;
	}

	/** Pick the one image on a line that is the hovered one, or null. */
	private chooseOnLine(lineText: string, host: ImageHost, view: MarkdownView): ParsedImage | null {
		const images = findImages(lineText).filter((i) => !i.remote);
		if (images.length === 0) return null;
		const sourcePath = view.file?.path ?? "";
		const wanted = this.wantedPathOf(host, view);
		if (wanted.path !== null) {
			return pickUniqueImage(images, wanted.path, (i) => this.resolveFile(i, sourcePath)?.path ?? null);
		}
		// A missing file has no path, so the one image whose target is unresolved decides.
		const unresolved = images.filter((i) => this.resolveFile(i, sourcePath) === null);
		if (wanted.name !== "") {
			const byName = pickUniqueByTarget(unresolved, wanted.name);
			if (byName) return byName;
		}
		// A placeholder without a usable name still points at the only unresolved image on its line.
		if (unresolved.length === 1) return unresolved[0];
		return null;
	}

	/** Pick among repeated images in a block by rendered order, for found and missing files. */
	private chooseByOrder(
		lines: { text: string; line: number }[],
		host: ImageHost,
		block: HTMLElement,
		view: MarkdownView
	): Located | null {
		const sourcePath = view.file?.path ?? "";
		const wanted = this.wantedPathOf(host, view);
		if (wanted.path !== null) {
			const occ = this.occurrenceOf(host, block, view, wanted.path);
			if (occ < 0) return null;
			const all: Located[] = [];
			for (const l of lines) {
				for (const image of findImages(l.text)) {
					if (!image.remote && this.resolveFile(image, sourcePath)?.path === wanted.path) {
						all.push({ line: l.line, image });
					}
				}
			}
			return occ < all.length ? all[occ] : null;
		}
		if (wanted.name !== "") {
			const occ = this.missingOccurrenceOf(host, block, view, wanted.name);
			if (occ < 0) return null;
			const all: Located[] = [];
			for (const l of lines) {
				for (const image of findImages(l.text)) {
					if (!image.remote && this.resolveFile(image, sourcePath) === null) all.push({ line: l.line, image });
				}
			}
			const picked = pickByTargetOccurrence(
				all.map((a) => a.image),
				wanted.name,
				occ
			);
			if (!picked) return null;
			return all.find((a) => a.image === picked) ?? null;
		}
		return null;
	}

	/** Live Preview: the editor view tells exactly which line holds the element. */
	private locateInEditor(host: ImageHost, view: MarkdownView): ToolbarContext | null {
		const cm = (view.editor as unknown as { cm?: EditorView }).cm;
		if (!cm || !cm.contentDOM.contains(host)) return null;
		let pos: number;
		try {
			pos = cm.posAtDOM(host);
		} catch {
			return null;
		}
		const lineNo = cm.state.doc.lineAt(pos).number - 1;
		const fenced = fenceStateAt(this.noteLines(view.editor));
		if (fenced[lineNo]) return null;
		const lineText = view.editor.getLine(lineNo);
		const image = this.chooseOnLine(lineText, host, view);
		if (image) return { editor: view.editor, view, loc: { line: lineNo, image } };

		// The same file may appear twice on a line, as in a table row. The
		// rendered order then matches the source order.
		const block = host.closest<HTMLElement>(".cm-line, td, th, .callout");
		if (!block) return null;
		const found = this.chooseByOrder([{ text: lineText, line: lineNo }], host, block, view);
		return found ? { editor: view.editor, view, loc: found } : null;
	}

	/** Reading view: the section's source lines bound the search. */
	private locateInReading(host: ImageHost, view: MarkdownView): ToolbarContext | null {
		const section = this.findSection(host);
		if (!section || section.path !== view.file?.path) return null;
		const editor = view.editor;
		const last = Math.min(section.lineEnd, editor.lineCount() - 1);
		const fenced = fenceStateAt(this.noteLines(editor));

		const lines: { text: string; line: number }[] = [];
		const found: Located[] = [];
		for (let i = section.lineStart; i <= last; i++) {
			if (fenced[i]) continue;
			const text = editor.getLine(i);
			lines.push({ text, line: i });
			const image = this.chooseOnLine(text, host, view);
			if (image) found.push({ line: i, image });
		}
		if (found.length === 1) return { editor, view, loc: found[0] };
		if (found.length > 1) return null;

		// The same file appears more than once in the block: match by rendered order.
		const block = this.findSectionElement(host);
		if (!block) return null;
		const picked = this.chooseByOrder(lines, host, block, view);
		return picked ? { editor, view, loc: picked } : null;
	}

	private findSectionElement(host: HTMLElement): HTMLElement | null {
		let node: HTMLElement | null = host;
		while (node) {
			if (this.sections.has(node)) return node;
			node = node.parentElement;
		}
		return null;
	}

	private locateFromElement(host: ImageHost): ToolbarContext | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || !view.file || !view.containerEl.contains(host)) return null;
		if (host.closest(EMBED_BLOCK)) return null;
		const cm = (view.editor as unknown as { cm?: EditorView }).cm;
		if (cm && cm.contentDOM.contains(host)) return this.locateInEditor(host, view);
		if (host.closest(".markdown-preview-view, .markdown-rendered")) return this.locateInReading(host, view);
		return null;
	}

	private showToolbar(host: ImageHost): void {
		this.cancelHide();
		if (this.activeHost === host && this.toolbarEl) return;
		this.hideToolbar();

		const ctx = this.locateFromElement(host);
		if (!ctx || ctx.loc.image.remote) return;
		const missing = this.resolveFile(ctx.loc.image, ctx.view.file?.path ?? "") === null;

		this.activeHost = host;
		const bar = document.body.createDiv({ cls: "image-tidy-toolbar" });
		bar.setAttribute("role", "toolbar");
		bar.setAttribute("aria-label", "Image tidy");
		this.toolbarEl = bar;

		bar.addEventListener("mouseenter", () => this.cancelHide());
		bar.addEventListener("mouseleave", () => {
			if (this.settings.toolbarMode === "hover") this.scheduleHide();
		});

		const { editor, view, loc } = ctx;
		const current = loc.image;
		const addBtn = (label: string, active: boolean, action: () => void): void => {
			const btn = bar.createEl("button", { cls: "image-tidy-btn", text: label });
			if (active) btn.addClass("is-active");
			btn.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				action();
			});
		};
		const addSep = (): void => {
			bar.createSpan({ cls: "image-tidy-sep" });
		};
		const run = (text: string): void => {
			this.replaceImage(editor, loc, text);
			this.hideToolbar();
		};

		if (missing) {
			// The notice is shown when the user acts, not when the toolbar appears.
			bar.createSpan({ cls: "image-tidy-note", text: MSG_MISSING });
			addBtn("Reset", false, () => {
				new Notice(MSG_MISSING);
				run(resetImage(current));
			});
		} else {
			for (const p of this.settings.presets) {
				addBtn(String(p), current.width === p, () => run(buildImage(current, p, current.align)));
			}
			addSep();
			const effective = current.align ?? this.settings.defaultAlignment;
			const aligns: [string, Alignment][] = [
				["Left", "left"],
				["Centre", "center"],
				["Right", "right"],
			];
			for (const [label, value] of aligns) {
				addBtn(label, effective === value, () => run(buildImage(current, current.width, value)));
			}
			addSep();
			addBtn("Caption", false, () => {
				this.hideToolbar();
				this.promptCaption(editor, loc);
			});
			addBtn("Zoom", false, () => {
				const file = this.resolveFile(current, view.file?.path ?? "");
				this.hideToolbar();
				if (file) this.openViewer(file);
				else new Notice(MSG_MISSING);
			});
		}

		this.positionToolbar(bar, host);
	}

	/** The toolbar overlaps the top edge of the image so the pointer never crosses a gap. */
	private positionToolbar(bar: HTMLElement, host: ImageHost): void {
		const rect = host.getBoundingClientRect();
		const barRect = bar.getBoundingClientRect();
		let top = rect.top - barRect.height + 2;
		if (top < 4) top = Math.min(rect.top + 6, window.innerHeight - barRect.height - 4);
		let left = rect.left;
		const maxLeft = window.innerWidth - barRect.width - 4;
		if (left > maxLeft) left = Math.max(4, maxLeft);
		if (left < 4) left = 4;
		bar.setCssStyles({ top: `${Math.round(top)}px`, left: `${Math.round(left)}px` });
	}

	private openViewer(file: TFile): void {
		new ViewerModal(this.app, this.app.vault.getResourcePath(file), file.name, this.settings.wheelZoom).open();
	}
}

class CaptionModal extends Modal {
	private value: string;
	private onSave: (text: string) => void;

	constructor(app: App, initial: string, onSave: (text: string) => void) {
		super(app);
		this.value = initial;
		this.onSave = onSave;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass("image-tidy-caption-modal");
		this.titleEl.setText("Image caption");
		const input = contentEl.createEl("input", { type: "text", cls: "image-tidy-caption-input" });
		input.value = this.value;
		input.placeholder = "Type a caption";
		input.addEventListener("input", () => {
			this.value = input.value;
		});
		input.addEventListener("keydown", (e: KeyboardEvent) => {
			if (e.key === "Enter") {
				e.preventDefault();
				this.save();
			}
		});
		const row = contentEl.createDiv({ cls: "image-tidy-modal-buttons" });
		const save = row.createEl("button", { text: "Save", cls: "mod-cta" });
		save.addEventListener("click", () => this.save());
		const cancel = row.createEl("button", { text: "Cancel" });
		cancel.addEventListener("click", () => this.close());
		window.setTimeout(() => input.focus(), 0);
	}

	private save(): void {
		this.onSave(this.value);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ViewerModal extends Modal {
	private src: string;
	private label: string;
	private wheelZoom: boolean;
	private scale = 1;
	private offsetX = 0;
	private offsetY = 0;
	private imgEl: HTMLImageElement | null = null;
	private pointers = new Map<number, { x: number; y: number }>();
	private pinchStart = 0;
	private pinchScale = 1;
	private dragging = false;
	private lastX = 0;
	private lastY = 0;

	constructor(app: App, src: string, label: string, wheelZoom: boolean) {
		super(app);
		this.src = src;
		this.label = label;
		this.wheelZoom = wheelZoom;
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		modalEl.addClass("image-tidy-viewer");
		this.titleEl.setText("");
		this.titleEl.addClass("image-tidy-viewer-title");
		const stage = contentEl.createDiv({ cls: "image-tidy-stage" });
		const img = stage.createEl("img", { cls: "image-tidy-viewer-img" });
		img.src = this.src;
		img.alt = this.label;
		img.setAttribute("aria-label", this.label);
		img.draggable = false;
		this.imgEl = img;

		const controls = contentEl.createDiv({ cls: "image-tidy-viewer-controls" });
		const minus = controls.createEl("button", { text: "−" });
		minus.setAttribute("aria-label", "Zoom out");
		const reset = controls.createEl("button", { text: "Fit" });
		reset.setAttribute("aria-label", "Fit to window");
		const plus = controls.createEl("button", { text: "+" });
		plus.setAttribute("aria-label", "Zoom in");
		minus.addEventListener("click", () => this.setScale(this.scale / 1.25));
		plus.addEventListener("click", () => this.setScale(this.scale * 1.25));
		reset.addEventListener("click", () => {
			this.offsetX = 0;
			this.offsetY = 0;
			this.setScale(1);
		});

		stage.addEventListener(
			"wheel",
			(e: WheelEvent) => {
				if (!this.wheelZoom) return;
				e.preventDefault();
				this.setScale(this.scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
			},
			{ passive: false }
		);

		stage.addEventListener("pointerdown", (e: PointerEvent) => {
			stage.setPointerCapture(e.pointerId);
			this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
			if (this.pointers.size === 2) {
				this.pinchStart = this.pointerDistance();
				this.pinchScale = this.scale;
				this.dragging = false;
			} else {
				this.dragging = true;
				this.lastX = e.clientX;
				this.lastY = e.clientY;
			}
		});
		stage.addEventListener("pointermove", (e: PointerEvent) => {
			if (!this.pointers.has(e.pointerId)) return;
			this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
			if (this.pointers.size === 2 && this.pinchStart > 0) {
				this.setScale((this.pinchScale * this.pointerDistance()) / this.pinchStart);
			} else if (this.dragging) {
				this.offsetX += e.clientX - this.lastX;
				this.offsetY += e.clientY - this.lastY;
				this.lastX = e.clientX;
				this.lastY = e.clientY;
				this.applyTransform();
			}
		});
		const end = (e: PointerEvent): void => {
			this.pointers.delete(e.pointerId);
			if (this.pointers.size < 2) this.pinchStart = 0;
			if (this.pointers.size === 0) this.dragging = false;
		};
		stage.addEventListener("pointerup", end);
		stage.addEventListener("pointercancel", end);
	}

	private pointerDistance(): number {
		const pts = Array.from(this.pointers.values());
		if (pts.length < 2) return 0;
		return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
	}

	private setScale(value: number): void {
		this.scale = clampZoom(value);
		this.applyTransform();
	}

	private applyTransform(): void {
		if (!this.imgEl) return;
		this.imgEl.setCssStyles({
			transform: `translate(${this.offsetX}px, ${this.offsetY}px) scale(${this.scale})`,
		});
	}

	onClose(): void {
		this.contentEl.empty();
		this.pointers.clear();
	}
}

class ImageTidySettingTab extends PluginSettingTab {
	private plugin: ImageTidyPlugin;
	private presetMessage: HTMLElement | null = null;

	constructor(app: App, plugin: ImageTidyPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				heading: "Size",
				items: [
					{
						name: "Size presets",
						desc: "Widths in pixels, separated by commas",
						render: (setting) => {
							const message = createDiv({ cls: "image-tidy-setting-message" });
							setting.settingEl.after(message);
							this.presetMessage = message;
							setting.addText((text) => {
								text.setPlaceholder("200, 400, 600, 800");
								text.setValue(formatPresets(this.plugin.settings.presets));
								text.onChange(async (value) => {
									const result = parsePresets(value);
									if (result.presets.length === 0) {
										message.removeClass("is-info");
										message.setText(
											value.trim() === ""
												? "Add at least one width from 20 to 4000. The previous list stays in use."
												: "No valid width found. Use whole numbers from 20 to 4000. The previous list stays in use."
										);
										return;
									}
									if (result.invalid.length > 0) {
										message.removeClass("is-info");
										message.setText("Ignored: " + result.invalid.join(", ") + ". Use whole numbers from 20 to 4000.");
									} else {
										message.setText("");
									}
									this.plugin.settings.presets = result.presets;
									await this.plugin.saveSettings();
								});
							});
							return () => {
								message.remove();
								if (this.presetMessage === message) this.presetMessage = null;
							};
						},
					},
				],
			},
			{
				type: "group",
				heading: "Layout",
				items: [
					{
						name: "Default alignment",
						desc: "Used for resized or captioned images that have no alignment of their own",
						render: (setting) => {
							setting.addDropdown((dd) => {
								dd.addOption("left", "Left");
								dd.addOption("center", "Centre");
								dd.addOption("right", "Right");
								dd.setValue(this.plugin.settings.defaultAlignment);
								dd.onChange(async (value) => {
									if (value === "left" || value === "center" || value === "right") {
										this.plugin.settings.defaultAlignment = value;
										await this.plugin.saveSettings();
									}
								});
							});
						},
					},
					{
						name: "Show caption under image",
						render: (setting) => {
							setting.addToggle((tg) => {
								tg.setValue(this.plugin.settings.showCaption);
								tg.onChange(async (value) => {
									this.plugin.settings.showCaption = value;
									await this.plugin.saveSettings();
								});
							});
						},
					},
				],
			},
			{
				type: "group",
				heading: "Behaviour",
				items: [
					{
						name: "Show toolbar",
						render: (setting) => {
							setting.addDropdown((dd) => {
								dd.addOption("hover", "On hover");
								dd.addOption("click", "On click only");
								dd.setValue(this.plugin.settings.toolbarMode);
								dd.onChange(async (value) => {
									if (value === "hover" || value === "click") {
										this.plugin.settings.toolbarMode = value;
										await this.plugin.saveSettings();
									}
								});
							});
						},
					},
					{
						name: "Zoom with mouse wheel in viewer",
						render: (setting) => {
							setting.addToggle((tg) => {
								tg.setValue(this.plugin.settings.wheelZoom);
								tg.onChange(async (value) => {
									this.plugin.settings.wheelZoom = value;
									await this.plugin.saveSettings();
								});
							});
						},
					},
					{
						name: "Reset all to defaults",
						render: (setting) => {
							setting.addButton((btn) => {
								btn.setButtonText("Reset");
								btn.onClick(async () => {
									this.plugin.settings = sanitizeSettings(null);
									await this.plugin.saveSettings();
									this.presetMessage?.setText("");
									this.update();
									new Notice("Settings reset");
								});
							});
						},
					},
				],
			},
		];
	}
}
