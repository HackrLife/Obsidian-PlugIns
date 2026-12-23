import {
	App,
	Editor,
	ItemView,
	MarkdownView,
	Menu,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
	SettingGroupItem,
	TFile,
	WorkspaceLeaf,
	setIcon,
} from "obsidian";
import type { EditorView } from "@codemirror/view";
import {
	COLOURS,
	ColourId,
	ColourKey,
	Highlight,
	buildApplyEdits,
	buildConvertEdits,
	buildRemoveEdits,
	colourById,
	colourLabel,
	countByColour,
	filterHighlights,
	findHighlights,
	highlightAt,
	highlightsToMarkdown,
	isColourId,
	moveFocus,
	rangeTouchesCode,
	relocateHighlight,
	sanitizeFileName,
	sanitizeMeaning,
	uniqueNoteName,
	wordCountLabel,
} from "./logic";

interface HighlighterSettings {
	defaultColour: ColourId;
	meanings: Record<ColourId, string>;
	ribbon: boolean;
}

const DEFAULT_SETTINGS: HighlighterSettings = {
	defaultColour: "yellow",
	meanings: { red: "", orange: "", yellow: "", green: "", blue: "", purple: "" },
	ribbon: false,
};

const VIEW_TYPE = "highlighter-panel";

class ConfirmModal extends Modal {
	private message: string;
	private confirmLabel: string;
	private onConfirm: () => void;

	constructor(app: App, message: string, confirmLabel: string, onConfirm: () => void) {
		super(app);
		this.message = message;
		this.confirmLabel = confirmLabel;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		this.contentEl.createEl("p", { text: this.message });
		const row = this.contentEl.createDiv({ cls: "highlighter-confirm-row" });
		const cancel = row.createEl("button", { text: "Cancel" });
		cancel.addEventListener("click", () => this.close());
		const ok = row.createEl("button", { text: this.confirmLabel, cls: "mod-cta" });
		ok.addEventListener("click", () => {
			this.close();
			this.onConfirm();
		});
		cancel.focus();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ColourPopover {
	private plugin: HighlighterPlugin;
	private editor: Editor;
	private el: HTMLElement;
	private dots: HTMLElement[] = [];
	private legendRows: HTMLElement[] = [];
	private nameEl: HTMLElement;
	private focusIndex: number;
	private armed = -1;
	private lastPointerType = "mouse";
	private keyHandler: (e: KeyboardEvent) => void;
	private outsideHandler: (e: Event) => void;

	constructor(plugin: HighlighterPlugin, editor: Editor, startColour: ColourId, x: number, y: number) {
		this.plugin = plugin;
		this.editor = editor;
		this.focusIndex = Math.max(0, COLOURS.findIndex((c) => c.id === startColour));

		this.el = document.body.createDiv({ cls: "highlighter-popover" });
		this.el.setAttr("role", "dialog");
		this.el.setAttr("aria-label", "Choose highlight colour");
		this.el.setAttr("aria-modal", "false");

		const dotRow = this.el.createDiv({ cls: "highlighter-dots" });
		dotRow.setAttr("role", "radiogroup");
		COLOURS.forEach((c, i) => {
			const dot = dotRow.createEl("button", { cls: "highlighter-dot highlighter-colour-" + c.id });
			dot.setAttr("aria-label", c.name);
			dot.setAttr("role", "radio");
			dot.setAttr("type", "button");
			const check = dot.createSpan({ cls: "highlighter-dot-check" });
			setIcon(check, "check");
			dot.addEventListener("mousedown", (ev) => ev.preventDefault());
			dot.addEventListener("pointerdown", (ev) => {
				this.lastPointerType = ev.pointerType;
			});
			dot.addEventListener("touchstart", () => {
				this.lastPointerType = "touch";
			});
			dot.addEventListener("click", (ev) => {
				ev.preventDefault();
				if (this.lastPointerType === "touch") {
					if (this.armed === i) {
						this.apply(i);
					} else {
						this.armed = i;
						this.focusIndex = i;
						this.refresh();
					}
					return;
				}
				this.apply(i);
			});
			this.dots.push(dot);
		});

		this.nameEl = this.el.createDiv({ cls: "highlighter-focus-name" });
		this.nameEl.setAttr("aria-live", "polite");

		const list = this.el.createDiv({ cls: "highlighter-legend" });
		COLOURS.forEach((c, i) => {
			const row = list.createDiv({ cls: "highlighter-legend-row" });
			const meaning = plugin.settings.meanings[c.id].trim();
			row.setText(String(i + 1) + " " + c.name + (meaning ? " \u00B7 " + meaning : ""));
			this.legendRows.push(row);
		});

		this.el.createDiv({
			cls: "highlighter-hint",
			text: "0 removes \u00B7 Enter applies \u00B7 Esc closes",
		});

		this.position(x, y);
		this.refresh();

		this.keyHandler = (e: KeyboardEvent) => this.onKey(e);
		this.outsideHandler = (e: Event) => {
			if (e.target instanceof Node && !this.el.contains(e.target)) this.close();
		};
		document.addEventListener("keydown", this.keyHandler, true);
		document.addEventListener("mousedown", this.outsideHandler, true);
		document.addEventListener("touchstart", this.outsideHandler, true);
		plugin.setStatus(wordCountLabel(this.editor.getSelection()));
	}

	private position(x: number, y: number): void {
		const w = 300;
		const margin = 8;
		const left = Math.max(margin, Math.min(x, window.innerWidth - w - margin));
		this.el.setCssProps({ left: left + "px", top: y + "px" });
		const rect = this.el.getBoundingClientRect();
		if (rect.bottom > window.innerHeight - margin) {
			const above = y - rect.height - 28;
			this.el.setCssProps({ top: Math.max(margin, above) + "px" });
		}
	}

	private refresh(): void {
		this.dots.forEach((d, i) => {
			d.toggleClass("is-focused", i === this.focusIndex);
			d.setAttr("aria-checked", i === this.focusIndex ? "true" : "false");
		});
		const c = COLOURS[this.focusIndex];
		const meaning = this.plugin.settings.meanings[c.id].trim();
		this.nameEl.empty();
		this.nameEl.createEl("b", { text: c.name });
		if (meaning) this.nameEl.appendText(" \u00B7 " + meaning);
		this.legendRows.forEach((row, i) => row.toggleClass("is-focused", i === this.focusIndex));
	}

	private onKey(e: KeyboardEvent): void {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const key = e.key;
		const stop = (): void => {
			e.preventDefault();
			e.stopPropagation();
		};
		if (key === "Escape") {
			stop();
			this.close();
			return;
		}
		if (key >= "1" && key <= "6" && key.length === 1) {
			stop();
			this.apply(Number(key) - 1);
			return;
		}
		if (key === "0") {
			stop();
			const editor = this.editor;
			this.close();
			this.plugin.removeHighlight(editor);
			return;
		}
		if (key === "ArrowRight" || key === "ArrowDown") {
			stop();
			this.focusIndex = moveFocus(this.focusIndex, 1, COLOURS.length);
			this.refresh();
			return;
		}
		if (key === "ArrowLeft" || key === "ArrowUp") {
			stop();
			this.focusIndex = moveFocus(this.focusIndex, -1, COLOURS.length);
			this.refresh();
			return;
		}
		if (key === "Enter" || key === " ") {
			stop();
			this.apply(this.focusIndex);
			return;
		}
		if (key === "Tab") {
			stop();
			this.focusIndex = moveFocus(this.focusIndex, e.shiftKey ? -1 : 1, COLOURS.length);
			this.refresh();
			return;
		}
		// Any other key is swallowed so the note cannot be edited while the menu is open.
		if (key.length === 1 || key === "Backspace" || key === "Delete") {
			stop();
		}
	}

	private apply(index: number): void {
		const editor = this.editor;
		const colour = COLOURS[index].id;
		this.close();
		this.plugin.applyColour(editor, colour);
	}

	close(): void {
		document.removeEventListener("keydown", this.keyHandler, true);
		document.removeEventListener("mousedown", this.outsideHandler, true);
		document.removeEventListener("touchstart", this.outsideHandler, true);
		this.el.remove();
		this.plugin.setStatus("");
		if (this.plugin.popover === this) this.plugin.popover = null;
	}
}

class HighlightsView extends ItemView {
	private plugin: HighlighterPlugin;
	private filter: ColourKey | "all" = "all";
	private highlights: Highlight[] = [];
	private filePath = "";

	constructor(leaf: WorkspaceLeaf, plugin: HighlighterPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return "Highlights";
	}

	getIcon(): string {
		return "highlighter";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("highlighter-panel");
		await this.reload();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	async reload(): Promise<void> {
		const file = this.plugin.targetFile();
		if (file) {
			this.filePath = file.path;
			const text = await this.plugin.readFile(file);
			this.highlights = findHighlights(text);
		} else {
			this.filePath = "";
			this.highlights = [];
		}
		this.render();
	}

	getHighlights(): Highlight[] {
		return filterHighlights(this.highlights, this.filter);
	}

	private render(): void {
		const root = this.contentEl;
		root.empty();
		const header = root.createDiv({ cls: "highlighter-panel-header" });
		header.createSpan({ cls: "highlighter-panel-title", text: "Highlights" });
		const copy = header.createEl("button", { text: "Copy", cls: "highlighter-copy" });
		copy.addEventListener("click", () => {
			void this.plugin.copyHighlights(this.getHighlights());
		});

		root.createDiv({
			cls: "highlighter-panel-count",
			text: this.highlights.length + " in this note",
		});

		const counts = countByColour(this.highlights);
		const filters = root.createDiv({ cls: "highlighter-filters" });
		const makeChip = (key: ColourKey | "all", label: string, colour: ColourId | null, count: number): void => {
			const chip = filters.createEl("button", { cls: "highlighter-chip" });
			chip.setAttr("type", "button");
			if (this.filter === key) chip.addClass("is-active");
			if (colour) {
				chip.createSpan({ cls: "highlighter-chip-dot highlighter-colour-" + colour });
			}
			chip.appendText(label + " " + count);
			chip.addEventListener("click", () => {
				this.filter = key;
				this.render();
			});
		};
		makeChip("all", "All", null, this.highlights.length);
		for (const c of COLOURS) makeChip(c.id, c.name, c.id, counts[c.id]);
		if (counts.none > 0) makeChip("none", "No colour", null, counts.none);

		root.createDiv({ cls: "highlighter-divider" });

		const list = root.createDiv({ cls: "highlighter-list" });
		const shown = this.getHighlights();
		if (this.highlights.length === 0) {
			list.createDiv({ cls: "highlighter-empty", text: "No highlights in this note." });
			return;
		}
		if (shown.length === 0) {
			list.createDiv({ cls: "highlighter-empty", text: "No highlights in this colour." });
			return;
		}
		for (const h of shown) {
			const row = list.createDiv({ cls: "highlighter-row" });
			row.setAttr("tabindex", "0");
			row.setAttr("role", "button");
			const dot = row.createSpan({ cls: "highlighter-row-dot" });
			if (h.colour === "none") {
				dot.addClass("is-none");
			} else {
				dot.addClass("highlighter-colour-" + h.colour);
			}
			const body = row.createDiv({ cls: "highlighter-row-body" });
			body.createDiv({ cls: "highlighter-row-text", text: h.text });
			body.createDiv({
				cls: "highlighter-row-meta",
				text: colourLabel(h.colour, this.plugin.settings.meanings) + " \u00B7 line " + h.line,
			});
			const jump = (): void => {
				void this.plugin.jumpTo(this.filePath, h);
			};
			row.addEventListener("click", jump);
			row.addEventListener("keydown", (e: KeyboardEvent) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					jump();
				}
			});
		}
	}
}

export default class HighlighterPlugin extends Plugin {
	settings: HighlighterSettings = DEFAULT_SETTINGS;
	popover: ColourPopover | null = null;
	lastFile: TFile | null = null;
	private statusEl: HTMLElement | null = null;
	private ribbonEl: HTMLElement | null = null;
	private refreshTimer: number | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.statusEl = this.addStatusBarItem();
		this.statusEl.addClass("highlighter-status");
		this.setStatus("");

		this.registerView(VIEW_TYPE, (leaf) => new HighlightsView(leaf, this));

		this.addCommand({
			id: "choose-colour",
			name: "Highlight selection: choose colour",
			editorCheckCallback: (checking, editor, view) => {
				if (!this.canEdit(view)) return false;
				if (!checking) this.openPopover(editor);
				return true;
			},
		});

		for (const c of COLOURS) {
			this.addCommand({
				id: "colour-" + c.id,
				name: "Highlight selection: " + c.id,
				editorCheckCallback: (checking, editor, view) => {
					if (!this.canEdit(view)) return false;
					if (!checking) this.applyColour(editor, c.id);
					return true;
				},
			});
		}

		this.addCommand({
			id: "colour-default",
			name: "Highlight selection: default colour",
			editorCheckCallback: (checking, editor, view) => {
				if (!this.canEdit(view)) return false;
				if (!checking) this.applyColour(editor, this.settings.defaultColour);
				return true;
			},
		});

		this.addCommand({
			id: "remove-highlight",
			name: "Remove highlight",
			editorCheckCallback: (checking, editor, view) => {
				if (!this.canEdit(view)) return false;
				if (!checking) this.removeHighlight(editor);
				return true;
			},
		});

		this.addCommand({
			id: "show-panel",
			name: "Show highlights panel",
			callback: () => {
				void this.activatePanel();
			},
		});

		this.addCommand({
			id: "copy-markdown",
			name: "Copy highlights as Markdown",
			callback: () => {
				void this.copyCurrent();
			},
		});

		this.addCommand({
			id: "new-note",
			name: "Put highlights in a new note",
			callback: () => {
				void this.highlightsToNewNote();
			},
		});

		this.addCommand({
			id: "convert-old",
			name: "Convert old highlights in this note",
			editorCheckCallback: (checking, editor, view) => {
				if (!this.canEdit(view)) return false;
				if (!checking) this.convertOld(editor);
				return true;
			},
		});

		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu: Menu, editor: Editor, view) => {
				if (!this.canEdit(view)) return;
				menu.addItem((item) => {
					item
						.setTitle("Highlight\u2026")
						.setIcon("highlighter")
						.onClick(() => this.openPopover(editor));
				});
			}),
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				const f = this.currentFile();
				if (f) this.lastFile = f;
				this.scheduleRefresh();
			}),
		);
		this.registerEvent(
			this.app.workspace.on("editor-change", () => {
				this.scheduleRefresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (this.lastFile && file.path === this.lastFile.path) this.scheduleRefresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (this.lastFile && file.path === this.lastFile.path) {
					this.lastFile = null;
					this.scheduleRefresh();
				}
			}),
		);

		this.addSettingTab(new HighlighterSettingTab(this.app, this));
		this.updateRibbon();
	}

	onunload(): void {
		if (this.popover) this.popover.close();
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		if (this.ribbonEl) this.ribbonEl.remove();
	}

	async loadSettings(): Promise<void> {
		const data = (await this.loadData()) as Partial<HighlighterSettings> | null;
		const meanings = { ...DEFAULT_SETTINGS.meanings };
		if (data && data.meanings) {
			for (const c of COLOURS) {
				const v = data.meanings[c.id];
				if (typeof v === "string") meanings[c.id] = sanitizeMeaning(v);
			}
		}
		this.settings = {
			defaultColour:
				data && typeof data.defaultColour === "string" && isColourId(data.defaultColour)
					? data.defaultColour
					: DEFAULT_SETTINGS.defaultColour,
			meanings,
			ribbon: data && typeof data.ribbon === "boolean" ? data.ribbon : DEFAULT_SETTINGS.ribbon,
		};
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	updateRibbon(): void {
		if (this.ribbonEl) {
			this.ribbonEl.remove();
			this.ribbonEl = null;
		}
		if (this.settings.ribbon) {
			this.ribbonEl = this.addRibbonIcon("highlighter", "Show highlights panel", () => {
				void this.activatePanel();
			});
		}
	}

	setStatus(text: string): void {
		if (!this.statusEl) return;
		this.statusEl.setText(text);
		this.statusEl.toggleClass("is-hidden", text.length === 0);
	}

	/** True when the view is a note in editing mode that the user can change. */
	private canEdit(view: unknown): view is MarkdownView {
		if (!(view instanceof MarkdownView)) return false;
		if (view.getMode() !== "source") return false;
		const state = view.getState() as { readOnly?: boolean; source?: boolean };
		if (state.readOnly === true) return false;
		const cm = (view.editor as unknown as { cm?: EditorView }).cm;
		if (cm && cm.state.readOnly) return false;
		return true;
	}

	currentFile(): TFile | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		return view && view.file ? view.file : null;
	}

	/** The note the panel should describe: the active note, else the last one seen if it still exists. */
	targetFile(): TFile | null {
		const active = this.currentFile();
		if (active) {
			this.lastFile = active;
			return active;
		}
		if (this.lastFile) {
			const found = this.app.vault.getAbstractFileByPath(this.lastFile.path);
			if (found instanceof TFile) return found;
			this.lastFile = null;
		}
		return null;
	}

	async readFile(file: TFile): Promise<string> {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const v = leaf.view;
			if (v instanceof MarkdownView && v.file && v.file.path === file.path) {
				return v.editor.getValue();
			}
		}
		return this.app.vault.cachedRead(file);
	}

	private scheduleRefresh(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
				if (leaf.view instanceof HighlightsView) void leaf.view.reload();
			}
		}, 250);
	}

	openPopover(editor: Editor): void {
		if (this.popover) this.popover.close();
		const selection = editor.getSelection();
		if (selection.length === 0 || selection.trim().length === 0) {
			new Notice("Select some text first.");
			return;
		}
		const doc = editor.getValue();
		const from = editor.posToOffset(editor.getCursor("from"));
		const to = editor.posToOffset(editor.getCursor("to"));
		if (rangeTouchesCode(doc, from, to)) {
			new Notice("Highlights can't go inside code.");
			return;
		}
		const existing = highlightAt(findHighlights(doc), from, to);
		const start: ColourId =
			existing && existing.colour !== "none" ? existing.colour : this.settings.defaultColour;
		const { x, y } = this.selectionAnchor(editor);
		this.popover = new ColourPopover(this, editor, start, x, y);
	}

	private selectionAnchor(editor: Editor): { x: number; y: number } {
		try {
			const cm = (editor as unknown as { cm?: EditorView }).cm;
			if (cm) {
				const head = editor.posToOffset(editor.getCursor("to"));
				const coords = cm.coordsAtPos(head);
				if (coords) return { x: coords.left, y: coords.bottom + 6 };
			}
		} catch {
			// fall through to the default placement
		}
		return { x: window.innerWidth / 2 - 150, y: window.innerHeight / 3 };
	}

	applyColour(editor: Editor, colour: ColourId): void {
		const selection = editor.getSelection();
		if (selection.length === 0 || selection.trim().length === 0) {
			new Notice("Select some text first.");
			return;
		}
		const doc = editor.getValue();
		const from = editor.posToOffset(editor.getCursor("from"));
		const to = editor.posToOffset(editor.getCursor("to"));
		if (rangeTouchesCode(doc, from, to)) {
			new Notice("Highlights can't go inside code.");
			return;
		}
		const edits = buildApplyEdits(doc, from, to, colour);
		this.runEdits(editor, edits);
	}

	removeHighlight(editor: Editor): void {
		const doc = editor.getValue();
		const from = editor.posToOffset(editor.getCursor("from"));
		const to = editor.posToOffset(editor.getCursor("to"));
		const edits = buildRemoveEdits(doc, from, to);
		this.runEdits(editor, edits);
	}

	private runEdits(editor: Editor, edits: Array<{ from: number; to: number; insert: string }>): void {
		if (edits.length === 0) return;
		const changes = edits.map((e) => ({
			from: editor.offsetToPos(e.from),
			to: editor.offsetToPos(e.to),
			text: e.insert,
		}));
		editor.transaction({ changes });
	}

	private convertOld(editor: Editor): void {
		const doc = editor.getValue();
		const edits = buildConvertEdits(doc);
		if (edits.length === 0) {
			new Notice("No old highlights in this note.");
			return;
		}
		const n = edits.length;
		const message =
			"Convert " + n + (n === 1 ? " old highlight" : " old highlights") + " in this note?";
		new ConfirmModal(this.app, message, "Convert", () => {
			// Work out the edits again from the note as it is now, in case it changed.
			this.runEdits(editor, buildConvertEdits(editor.getValue()));
		}).open();
	}

	async activatePanel(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
		let leaf: WorkspaceLeaf | null = existing.length > 0 ? existing[0] : null;
		if (!leaf) {
			leaf = this.app.workspace.getRightLeaf(false);
			if (!leaf) return;
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await this.app.workspace.revealLeaf(leaf);
		if (leaf.view instanceof HighlightsView) await leaf.view.reload();
	}

	async copyHighlights(highlights: Highlight[]): Promise<void> {
		if (highlights.length === 0) {
			new Notice("No highlights in this note.");
			return;
		}
		const md = highlightsToMarkdown(highlights, this.settings.meanings);
		try {
			await navigator.clipboard.writeText(md);
			new Notice("Copied " + highlights.length + (highlights.length === 1 ? " highlight." : " highlights."));
		} catch {
			new Notice("Could not copy to the clipboard.");
		}
	}

	private async copyCurrent(): Promise<void> {
		const file = this.targetFile();
		if (!file) {
			new Notice("Open a note first.");
			return;
		}
		const text = await this.readFile(file);
		await this.copyHighlights(findHighlights(text));
	}

	private async highlightsToNewNote(): Promise<void> {
		const file = this.targetFile();
		if (!file) {
			new Notice("Open a note first.");
			return;
		}
		const text = await this.readFile(file);
		const highlights = findHighlights(text);
		if (highlights.length === 0) {
			new Notice("No highlights in this note.");
			return;
		}
		const base = sanitizeFileName(file.basename + " highlights");
		const folder = file.parent && file.parent.path !== "/" ? file.parent.path + "/" : "";
		const taken = new Set<string>();
		for (const f of this.app.vault.getMarkdownFiles()) taken.add(f.path.toLowerCase());
		const name = uniqueNoteName(base, (n) => taken.has((folder + n + ".md").toLowerCase()));
		const md = highlightsToMarkdown(highlights, this.settings.meanings, file.basename);
		try {
			const created = await this.app.vault.create(folder + name + ".md", md);
			new Notice("Created " + created.basename + ".");
		} catch {
			new Notice("Could not create the note.");
		}
	}

	private findNoteView(path: string): MarkdownView | null {
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active && active.file && active.file.path === path) return active;
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (leaf.view instanceof MarkdownView && leaf.view.file?.path === path) {
				return leaf.view;
			}
		}
		return null;
	}

	async jumpTo(path: string, h: Highlight): Promise<void> {
		let view = this.findNoteView(path);
		if (view) {
			await this.app.workspace.revealLeaf(view.leaf);
		} else {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) return;
			const leaf = this.app.workspace.getLeaf("tab");
			await leaf.openFile(file);
			await this.app.workspace.revealLeaf(leaf);
			view = leaf.view instanceof MarkdownView ? leaf.view : null;
		}
		if (!view) return;
		const editor = view.editor;
		const current = relocateHighlight(editor.getValue(), h);
		if (!current) {
			new Notice("That highlight has changed. The list will refresh.");
			this.scheduleRefresh();
			return;
		}
		if (view.getMode() === "preview") {
			view.leaf.setEphemeralState({ line: current.line - 1 });
			return;
		}
		const from = editor.offsetToPos(current.innerFrom);
		const to = editor.offsetToPos(current.innerTo);
		editor.setSelection(from, to);
		editor.scrollIntoView({ from, to }, true);
		editor.focus();
	}
}

class HighlighterSettingTab extends PluginSettingTab {
	private plugin: HighlighterPlugin;

	constructor(app: App, plugin: HighlighterPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const meaningItems: SettingGroupItem[] = [
			{
				name: "Labels",
				desc: "Optional short label for each colour, up to 24 characters.",
			},
		];
		for (const c of COLOURS) {
			meaningItems.push({
				name: colourById(c.id).name + " means",
				render: (setting) => {
					setting.addText((text) => {
						text.setPlaceholder(c.name);
						text.inputEl.maxLength = 24;
						text.inputEl.setAttr("aria-label", c.name + " meaning");
						text.setValue(this.plugin.settings.meanings[c.id]);
						text.onChange(async (value) => {
							this.plugin.settings.meanings[c.id] = sanitizeMeaning(value);
							await this.plugin.saveSettings();
						});
					});
				},
			});
		}

		return [
			{
				name: "Default colour",
				desc: "Used by the default colour command.",
				render: (setting) => {
					setting.addDropdown((dd) => {
						for (const c of COLOURS) dd.addOption(c.id, c.name);
						dd.setValue(this.plugin.settings.defaultColour);
						dd.onChange(async (value) => {
							if (isColourId(value)) {
								this.plugin.settings.defaultColour = value;
								await this.plugin.saveSettings();
							}
						});
					});
				},
			},
			{
				type: "group",
				heading: "Colour meanings",
				items: meaningItems,
			},
			{
				name: "Add ribbon button",
				desc: "Adds a button that opens the highlights panel.",
				render: (setting) => {
					setting.addToggle((toggle) => {
						toggle.setValue(this.plugin.settings.ribbon);
						toggle.onChange(async (value) => {
							this.plugin.settings.ribbon = value;
							await this.plugin.saveSettings();
							this.plugin.updateRibbon();
						});
					});
				},
			},
		];
	}
}
