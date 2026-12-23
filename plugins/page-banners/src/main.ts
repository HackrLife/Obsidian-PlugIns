import {
	App,
	FuzzySuggestModal,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	TFile,
	WorkspaceLeaf,
	type SettingDefinitionItem,
} from "obsidian";
import {
	DEFAULT_BANNER_SETTINGS,
	NO_IMAGES_MESSAGE,
	URL_NOTICE,
	bannerFrontmatterValue,
	candidatePaths,
	clampHeight,
	clampPosition,
	isImagePath,
	isRecord,
	missingMessage,
	parseBannerValue,
	parseSettings,
	positionFromDrag,
	positionLabel,
	readFrontmatterKey,
	readPosition,
	removeFrontmatterKeys,
	setFrontmatterKey,
	stepPosition,
	type BannerSettings,
} from "./logic";

const BANNER_CLASS = "page-banners-banner";
const RETRY_DELAY_MS = 150;
const MAX_RETRIES = 8;
const KEY_SAVE_DELAY_MS = 600;

/** A position change made with the keyboard that has not been written yet. */
interface PendingSave {
	file: TFile;
	position: number;
	timer: number;
}

class ImagePickerModal extends FuzzySuggestModal<TFile> {
	private files: TFile[];
	private onChoose: (file: TFile) => void;

	constructor(app: App, files: TFile[], onChoose: (file: TFile) => void) {
		super(app);
		this.files = files;
		this.onChoose = onChoose;
		this.setPlaceholder("Search images");
		this.emptyStateText = NO_IMAGES_MESSAGE;
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(item: TFile): string {
		return item.path;
	}

	onChooseItem(item: TFile): void {
		this.onChoose(item);
	}
}

export default class PageBannersPlugin extends Plugin {
	settings: BannerSettings = { ...DEFAULT_BANNER_SETTINGS };
	/** Web addresses already announced, keyed by note path. One notice per note and value. */
	private urlNoticeKey = new Map<string, string>();
	private dragCleanup: (() => void) | null = null;
	private renderedKey = new WeakMap<HTMLElement, string>();
	private pendingTimers = new Set<number>();
	private retryCounts = new WeakMap<WorkspaceLeaf, number>();
	/** Keyboard position changes waiting to be written, keyed by note path. */
	private pendingSaves = new Map<string, PendingSave>();
	/** Last position written per note, kept only until the next metadata cache update for that note. */
	private writtenPositions = new Map<string, number>();

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addCommand({
			id: "choose-banner-image",
			name: "Choose banner image",
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (!view || !view.file) {
					return false;
				}
				if (!checking) {
					this.chooseImage(view.file);
				}
				return true;
			},
		});

		this.addCommand({
			id: "remove-banner",
			name: "Remove banner",
			checkCallback: (checking) => this.runBannerCommand(checking, (file) => this.removeBanner(file)),
		});

		this.addCommand({
			id: "reset-banner-position",
			name: "Reset banner position",
			checkCallback: (checking) =>
				this.runBannerCommand(checking, (file) => this.resetPosition(file)),
		});

		this.addCommand({
			id: "move-banner-up",
			name: "Move banner up",
			checkCallback: (checking) =>
				// Moving the banner image up on screen shows a lower part of it.
				this.runBannerCommand(checking, (file) => this.nudge(file, 1)),
		});

		this.addCommand({
			id: "move-banner-down",
			name: "Move banner down",
			checkCallback: (checking) =>
				// Moving the banner image down on screen shows a higher part of it.
				this.runBannerCommand(checking, (file) => this.nudge(file, -1)),
		});

		this.addSettingTab(new PageBannersSettingTab(this.app, this));

		this.registerEvent(this.app.workspace.on("layout-change", () => this.refreshAll()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refreshAll()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.refreshAll()));
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				this.settleWrittenPosition(file);
				if (!this.dragCleanup) {
					this.refreshFile(file);
				}
			})
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				this.movePendingState(oldPath, file.path);
				this.refreshAll();
			})
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				this.dropPendingState(file.path);
				this.refreshAll();
			})
		);

		this.app.workspace.onLayoutReady(() => this.refreshAll());
	}

	onunload(): void {
		if (this.dragCleanup) {
			this.dragCleanup();
		}
		this.flushAllPending();
		for (const id of this.pendingTimers) {
			window.clearTimeout(id);
		}
		this.pendingTimers.clear();
		this.urlNoticeKey.clear();
		this.writtenPositions.clear();
		this.removeAllBanners();
	}

	async loadSettings(): Promise<void> {
		const data: unknown = await this.loadData();
		this.settings = parseSettings(data);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** Runs a callback later and tracks the timer so it is cleared on unload. */
	private schedule(callback: () => void, delay: number): number {
		const id = window.setTimeout(() => {
			this.pendingTimers.delete(id);
			callback();
		}, delay);
		this.pendingTimers.add(id);
		return id;
	}

	private cancel(id: number): void {
		window.clearTimeout(id);
		this.pendingTimers.delete(id);
	}

	// ---------- pending keyboard saves ----------

	/** Remembers a keyboard position change and writes it shortly after the last key press. */
	private queueSave(file: TFile, position: number): void {
		const existing = this.pendingSaves.get(file.path);
		if (existing) {
			this.cancel(existing.timer);
		}
		const path = file.path;
		const timer = this.schedule(() => this.flushPending(path), KEY_SAVE_DELAY_MS);
		this.pendingSaves.set(path, { file, position, timer });
	}

	/** Writes the waiting change for one note, always to the note it was made for. */
	private flushPending(path: string): void {
		const pending = this.pendingSaves.get(path);
		if (!pending) {
			return;
		}
		this.cancel(pending.timer);
		this.pendingSaves.delete(path);
		this.writePositionToFile(pending.file, pending.position);
	}

	private flushAllPending(): void {
		for (const path of Array.from(this.pendingSaves.keys())) {
			this.flushPending(path);
		}
	}

	private discardPending(path: string): void {
		const pending = this.pendingSaves.get(path);
		if (pending) {
			this.cancel(pending.timer);
			this.pendingSaves.delete(path);
		}
	}

	private movePendingState(oldPath: string, newPath: string): void {
		const pending = this.pendingSaves.get(oldPath);
		if (pending) {
			this.cancel(pending.timer);
			this.pendingSaves.delete(oldPath);
			const abstract = this.app.vault.getAbstractFileByPath(newPath);
			if (abstract instanceof TFile) {
				this.queueSave(abstract, pending.position);
			}
		}
		const written = this.writtenPositions.get(oldPath);
		if (written !== undefined) {
			this.writtenPositions.delete(oldPath);
			this.writtenPositions.set(newPath, written);
		}
		const notice = this.urlNoticeKey.get(oldPath);
		if (notice !== undefined) {
			this.urlNoticeKey.delete(oldPath);
			this.urlNoticeKey.set(newPath, notice);
		}
	}

	private dropPendingState(path: string): void {
		this.discardPending(path);
		this.writtenPositions.delete(path);
		this.urlNoticeKey.delete(path);
	}

	/** The first cache update for a note replaces the remembered written position, whatever it holds. */
	private settleWrittenPosition(file: TFile): void {
		this.writtenPositions.delete(file.path);
	}

	// ---------- commands and frontmatter writes ----------

	private getFrontmatter(file: TFile): Record<string, unknown> | undefined {
		const cache = this.app.metadataCache.getFileCache(file);
		const fm: unknown = cache?.frontmatter;
		return isRecord(fm) ? fm : undefined;
	}

	private hasBannerKey(file: TFile): boolean {
		const fm = this.getFrontmatter(file);
		return !!fm && Object.prototype.hasOwnProperty.call(fm, "banner");
	}

	/** Works in editing and reading view; offers the command only when the note has a banner. */
	private runBannerCommand(checking: boolean, run: (file: TFile) => void): boolean {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file ?? null;
		if (!file || !this.hasBannerKey(file)) {
			return false;
		}
		if (!checking) {
			run(file);
		}
		return true;
	}

	/**
	 * Applies a text change to a note. When the note is open in an editing view,
	 * only the frontmatter block is replaced through the editor so undo is one step.
	 * Otherwise the file is updated with vault.process in the background.
	 * Returns true when the text changes, or, for a background write, when a
	 * write was started. The optional callback runs after a background write
	 * finishes, with whether the text really changed, or with an error.
	 */
	private updateText(
		file: TFile,
		transform: (text: string) => string,
		onDone?: (changed: boolean, error: boolean) => void
	): boolean {
		const view = this.editorViewFor(file);
		if (view) {
			const editor = view.editor;
			const current = editor.getValue();
			const next = transform(current);
			if (next === current) {
				return false;
			}
			this.replaceFrontmatterInEditor(view, current, next);
			return true;
		}
		let changed = false;
		this.app.vault
			.process(file, (text) => {
				const next = transform(text);
				changed = next !== text;
				return next;
			})
			.then(
				() => {
					if (onDone) {
						onDone(changed, false);
					}
				},
				() => {
					if (onDone) {
						onDone(false, true);
					}
				}
			);
		return true;
	}

	private editorViewFor(file: TFile): MarkdownView | null {
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active && active.file?.path === file.path && active.getMode() !== "preview") {
			return active;
		}
		return null;
	}

	private replaceFrontmatterInEditor(view: MarkdownView, current: string, next: string): void {
		const editor = view.editor;
		const curEnd = this.frontmatterEndLine(current);
		const nextEnd = this.frontmatterEndLine(next);
		const eol = current.includes("\r\n") ? "\r\n" : "\n";
		const curLines = current.split(/\r?\n/);
		const nextLines = next.split(/\r?\n/);
		const cursor = editor.getCursor();

		if (curEnd >= 0 && nextEnd >= 0) {
			editor.replaceRange(
				nextLines.slice(0, nextEnd + 1).join(eol),
				{ line: 0, ch: 0 },
				{ line: curEnd, ch: curLines[curEnd].length }
			);
		} else if (curEnd >= 0 && nextEnd < 0) {
			const removeTo =
				curEnd + 1 < curLines.length
					? { line: curEnd + 1, ch: 0 }
					: { line: curEnd, ch: curLines[curEnd].length };
			editor.replaceRange("", { line: 0, ch: 0 }, removeTo);
			// Keep the cursor at the start of the note when it sat inside the removed block.
			if (cursor.line <= curEnd) {
				editor.setCursor({ line: 0, ch: 0 });
			}
		} else if (curEnd < 0 && nextEnd >= 0) {
			editor.replaceRange(
				nextLines.slice(0, nextEnd + 1).join(eol) + eol,
				{ line: 0, ch: 0 }
			);
		}
	}

	private frontmatterEndLine(text: string): number {
		const lines = text.split(/\r?\n/);
		if (lines.length === 0 || lines[0].trim() !== "---") {
			return -1;
		}
		for (let i = 1; i < lines.length; i++) {
			const t = lines[i].trim();
			if (t === "---" || t === "...") {
				return i;
			}
		}
		return -1;
	}

	private chooseImage(file: TFile): void {
		const files = this.app.vault
			.getFiles()
			.filter((f) => isImagePath(f.path))
			.sort((a, b) => a.path.localeCompare(b.path));
		if (files.length === 0) {
			new Notice(NO_IMAGES_MESSAGE);
			return;
		}
		new ImagePickerModal(this.app, files, (image) => {
			this.updateText(file, (text) =>
				setFrontmatterKey(text, "banner", bannerFrontmatterValue(image.name))
			);
		}).open();
	}

	private removeBanner(file: TFile): void {
		this.discardPending(file.path);
		this.writtenPositions.delete(file.path);
		this.updateText(file, (text) => removeFrontmatterKeys(text, ["banner", "banner_y"]));
	}

	private resetPosition(file: TFile): void {
		this.discardPending(file.path);
		this.writtenPositions.delete(file.path);
		this.updateText(file, (t) => removeFrontmatterKeys(t, ["banner_y"]));
	}

	private nudge(file: TFile, direction: 1 | -1): void {
		const pending = this.pendingSaves.get(file.path);
		let base: number;
		if (pending) {
			base = pending.position;
			this.discardPending(file.path);
		} else {
			base = this.currentPosition(file);
		}
		this.writePositionToFile(file, stepPosition(base, direction));
	}

	/**
	 * Position for a note: the open editor's text first, then the last value
	 * written that the cache has not reported yet, then the cache, then the default.
	 */
	private currentPosition(file: TFile): number {
		const view = this.editorViewFor(file);
		if (view) {
			const fromText = readFrontmatterKey(view.editor.getValue(), "banner_y");
			if (fromText !== null) {
				return readPosition(fromText, this.settings.defaultPosition);
			}
		}
		const written = this.writtenPositions.get(file.path);
		if (written !== undefined) {
			return written;
		}
		const fm = this.getFrontmatter(file);
		return readPosition(fm?.["banner_y"], this.settings.defaultPosition);
	}

	private writePositionToFile(file: TFile, position: number): void {
		const clamped = clampPosition(position);
		const value = String(clamped);
		const path = file.path;
		// Remembered before the write starts, so a second step made right away
		// begins from this value. Dropped again when the write finishes without
		// a change or fails.
		this.writtenPositions.set(path, clamped);
		const started = this.updateText(
			file,
			(text) => setFrontmatterKey(text, "banner_y", value),
			(changed, error) => {
				if (error) {
					this.dropWrittenPosition(path, clamped);
					new Notice("Could not save the banner position.");
				} else if (!changed) {
					this.dropWrittenPosition(path, clamped);
				}
			}
		);
		if (!started) {
			this.writtenPositions.delete(path);
		}
	}

	/** Forgets a remembered position, but only if a newer step has not replaced it. */
	private dropWrittenPosition(path: string, position: number): void {
		if (this.writtenPositions.get(path) === position) {
			this.writtenPositions.delete(path);
		}
	}

	// ---------- rendering ----------

	private markdownLeaves(): WorkspaceLeaf[] {
		return this.app.workspace.getLeavesOfType("markdown");
	}

	refreshAll(): void {
		for (const leaf of this.markdownLeaves()) {
			this.renderLeaf(leaf);
		}
	}

	private refreshFile(file: TFile): void {
		for (const leaf of this.markdownLeaves()) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === file.path) {
				this.renderLeaf(leaf);
			}
		}
	}

	private removeAllBanners(): void {
		document.querySelectorAll("." + BANNER_CLASS).forEach((el) => el.remove());
	}

	/** Tries again shortly when the note's content container is not in the page yet. */
	private retryLater(leaf: WorkspaceLeaf): void {
		const used = this.retryCounts.get(leaf) ?? 0;
		if (used >= MAX_RETRIES) {
			return;
		}
		this.retryCounts.set(leaf, used + 1);
		this.schedule(() => this.renderLeaf(leaf), RETRY_DELAY_MS);
	}

	private findImage(candidates: string[], sourcePath: string): TFile | null {
		for (const candidate of candidates) {
			const target = this.app.metadataCache.getFirstLinkpathDest(candidate, sourcePath);
			if (target instanceof TFile && isImagePath(target.path)) {
				return target;
			}
		}
		return null;
	}

	private renderLeaf(leaf: WorkspaceLeaf): void {
		const view = leaf.view;
		if (!(view instanceof MarkdownView)) {
			return;
		}
		const container = view.containerEl;
		const file = view.file;
		const mode = view.getMode();

		const remove = (): void => {
			container.querySelectorAll("." + BANNER_CLASS).forEach((el) => el.remove());
		};

		if (!file) {
			remove();
			return;
		}

		// A banner that is about to be redrawn must not lose a waiting keyboard change.
		// Writing it first keeps it tied to this note and keeps it from being lost.
		const waiting = this.pendingSaves.get(file.path);
		const existingBanner = container.querySelector<HTMLElement>("." + BANNER_CLASS);

		const fm = this.getFrontmatter(file);
		const hasBanner = !!fm && Object.prototype.hasOwnProperty.call(fm, "banner");
		if (!hasBanner) {
			if (waiting) {
				this.discardPending(file.path);
			}
			this.clearUrlNotice(file.path);
			remove();
			return;
		}

		// The banner goes before the sizer, which holds the title and the note body.
		const sizer = container.querySelector<HTMLElement>(
			mode === "preview" ? ".markdown-preview-sizer" : ".cm-sizer"
		);
		const parent = sizer?.parentElement ?? null;
		if (!sizer || !parent) {
			remove();
			this.retryLater(leaf);
			return;
		}
		this.retryCounts.delete(leaf);

		const existing = existingBanner;

		if (mode === "preview" && !this.settings.showInReading) {
			remove();
			return;
		}
		if (mode !== "preview" && !this.settings.showInEditing) {
			remove();
			return;
		}

		const parsed = parseBannerValue(fm?.["banner"]);
		if (parsed.kind === "empty") {
			this.clearUrlNotice(file.path);
			remove();
			return;
		}
		if (parsed.kind === "url") {
			// One notice per note and value, even when the note is open in several panes.
			if (this.urlNoticeKey.get(file.path) !== parsed.path) {
				this.urlNoticeKey.set(file.path, parsed.path);
				new Notice(URL_NOTICE);
			}
			remove();
			return;
		}
		this.clearUrlNotice(file.path);

		const imageFile = this.findImage(candidatePaths(parsed), file.path);
		const position = waiting ? waiting.position : this.currentPosition(file);

		const key = [
			mode,
			file.path,
			imageFile ? imageFile.path : "missing:" + parsed.path,
			position,
			this.settings.height,
			this.settings.rounded ? "r" : "s",
		].join("|");

		// Keep the existing element when nothing changed, to avoid flicker.
		if (
			existing &&
			existing.parentElement === parent &&
			existing.nextElementSibling === sizer &&
			this.renderedKey.get(existing) === key
		) {
			return;
		}
		if (this.dragCleanup && existing && existing.hasClass("is-dragging")) {
			return;
		}

		// The old banner is about to be replaced, so save its waiting change now.
		if (existing) {
			this.flushPending(file.path);
		}
		remove();

		const banner = createDiv({ cls: BANNER_CLASS });
		banner.addClass(mode === "preview" ? "is-reading" : "is-editing");
		if (this.settings.rounded) {
			banner.addClass("is-rounded");
		}
		banner.setCssProps({ "--page-banners-height": this.settings.height + "px" });

		if (!imageFile) {
			banner.addClass("is-missing");
			banner.setAttribute("role", "note");
			banner.createSpan({
				cls: "page-banners-missing",
				text: missingMessage(candidatePaths(parsed)[0] ?? parsed.path),
			});
		} else {
			this.buildImageBanner(banner, imageFile, file, this.currentPosition(file));
		}

		this.renderedKey.set(banner, key);
		parent.insertBefore(banner, sizer);
	}

	/** Forgets the remembered web-address notice for a note so it can show again later. */
	private clearUrlNotice(path: string): void {
		this.urlNoticeKey.delete(path);
	}

	private buildImageBanner(banner: HTMLElement, image: TFile, note: TFile, initial: number): void {
		banner.setAttribute("tabindex", "0");
		banner.setAttribute("role", "slider");
		banner.setAttribute("aria-orientation", "vertical");
		banner.setAttribute("aria-valuemin", "0");
		banner.setAttribute("aria-valuemax", "100");
		banner.setAttribute(
			"aria-label",
			"Banner position for " + image.name + ". Drag or use the up and down arrow keys."
		);

		const img = banner.createEl("img", { cls: "page-banners-image" });
		img.setAttribute("alt", "");
		img.setAttribute("draggable", "false");
		img.src = this.app.vault.getResourcePath(image);

		let position = initial;
		const hint = banner.createDiv({ cls: "page-banners-hint" });

		const apply = (value: number): void => {
			position = clampPosition(value);
			img.setCssProps({ "--page-banners-y": position + "%" });
			hint.setText(positionLabel(position));
			banner.setAttribute("aria-valuenow", String(position));
			banner.setAttribute("aria-valuetext", position + " percent");
		};
		apply(position);

		let startY = 0;
		let startPosition = position;
		let activePointer: number | null = null;

		const stopDrag = (save: boolean): void => {
			if (activePointer === null) {
				return;
			}
			const pointer = activePointer;
			activePointer = null;
			banner.removeClass("is-dragging");
			try {
				if (banner.hasPointerCapture(pointer)) {
					banner.releasePointerCapture(pointer);
				}
			} catch {
				// The pointer may already be gone; nothing to release.
			}
			this.dragCleanup = null;
			if (save && position !== startPosition) {
				this.writePositionToFile(note, position);
			}
		};

		// These listeners belong to the banner element, so they are released with it.
		banner.addEventListener("pointerdown", (evt: PointerEvent) => {
			if (evt.pointerType === "mouse" && evt.button !== 0) {
				return;
			}
			this.flushPending(note.path);
			activePointer = evt.pointerId;
			startY = evt.clientY;
			startPosition = position;
			this.dragCleanup = () => stopDrag(false);
			banner.addClass("is-dragging");
			try {
				banner.setPointerCapture(evt.pointerId);
			} catch {
				// Dragging still works while the pointer stays over the banner.
			}
			// Do not call preventDefault so the banner can take focus on click.
			if (document.activeElement !== banner) {
				banner.focus({ preventScroll: true });
			}
		});

		banner.addEventListener("pointermove", (evt: PointerEvent) => {
			if (activePointer !== evt.pointerId) {
				return;
			}
			const travel = Math.max(1, img.clientHeight || banner.clientHeight);
			apply(positionFromDrag(startPosition, startY, evt.clientY, travel));
		});

		banner.addEventListener("pointerup", (evt: PointerEvent) => {
			if (activePointer === evt.pointerId) {
				stopDrag(true);
			}
		});
		banner.addEventListener("pointercancel", (evt: PointerEvent) => {
			if (activePointer === evt.pointerId) {
				stopDrag(true);
			}
		});
		banner.addEventListener("lostpointercapture", (evt: PointerEvent) => {
			if (activePointer === evt.pointerId) {
				stopDrag(true);
			}
		});

		// Arrow keys change the position on screen. The value is written once,
		// shortly after the last key press, so held keys do not cause many writes.
		// The waiting change is tied to this note, and is written on blur, when the
		// banner is redrawn, when the note closes and when the plugin unloads.
		banner.addEventListener("keydown", (evt: KeyboardEvent) => {
			if (evt.key !== "ArrowUp" && evt.key !== "ArrowDown") {
				return;
			}
			evt.preventDefault();
			apply(stepPosition(position, evt.key === "ArrowDown" ? -1 : 1));
			this.queueSave(note, position);
		});
		banner.addEventListener("blur", () => this.flushPending(note.path));
	}
}

class PageBannersSettingTab extends PluginSettingTab {
	private plugin: PageBannersPlugin;

	constructor(app: App, plugin: PageBannersPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: "Banner height",
				desc: "How tall the banner is, in pixels.",
				render: (setting) => {
					setting.addSlider((slider) =>
						slider
							.setLimits(80, 400, 10)
							.setValue(this.plugin.settings.height)
							.onChange(async (value) => {
								this.plugin.settings.height = clampHeight(value);
								await this.plugin.saveSettings();
								this.plugin.refreshAll();
							})
					);
				},
			},
			{
				name: "Default position",
				desc: "Used when a note has no banner_y value, in percent.",
				render: (setting) => {
					setting.addSlider((slider) =>
						slider
							.setLimits(0, 100, 1)
							.setValue(this.plugin.settings.defaultPosition)
							.onChange(async (value) => {
								this.plugin.settings.defaultPosition = clampPosition(value);
								await this.plugin.saveSettings();
								this.plugin.refreshAll();
							})
					);
				},
			},
			{
				name: "Show in editing view",
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.showInEditing).onChange(async (value) => {
							this.plugin.settings.showInEditing = value;
							await this.plugin.saveSettings();
							this.plugin.refreshAll();
						})
					);
				},
			},
			{
				name: "Show in reading view",
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.showInReading).onChange(async (value) => {
							this.plugin.settings.showInReading = value;
							await this.plugin.saveSettings();
							this.plugin.refreshAll();
						})
					);
				},
			},
			{
				name: "Rounded corners",
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle.setValue(this.plugin.settings.rounded).onChange(async (value) => {
							this.plugin.settings.rounded = value;
							await this.plugin.saveSettings();
							this.plugin.refreshAll();
						})
					);
				},
			},
		];
	}
}
