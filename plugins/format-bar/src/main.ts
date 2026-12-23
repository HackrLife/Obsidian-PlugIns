import {
	App,
	Editor,
	MarkdownFileInfo,
	MarkdownView,
	Menu,
	Plugin,
	PluginSettingTab,
	Setting,
	SettingDefinitionItem,
	setIcon,
} from "obsidian";
import {
	ButtonId,
	ButtonState,
	LinePrefixKind,
	MARKERS,
	buildLink,
	buildTable,
	clearFormatting,
	countFitting,
	defaultButtons,
	isFencedBlock,
	moveItem,
	normalizeButtons,
	removeHeading,
	toggleCodeBlock,
	toggleLinePrefix,
	toggleWrap,
} from "./logic";

interface FormatBarSettings {
	showToolbar: boolean;
	buttons: ButtonState[];
	compact: boolean;
	hideInReading: boolean;
}

function defaultSettings(): FormatBarSettings {
	return {
		showToolbar: true,
		buttons: defaultButtons(),
		compact: false,
		hideInReading: true,
	};
}

interface ButtonDef {
	id: ButtonId;
	label: string;
	icon: string;
}

const BUTTON_DEFS: Record<ButtonId, ButtonDef> = {
	bold: { id: "bold", label: "Bold", icon: "bold" },
	italic: { id: "italic", label: "Italic", icon: "italic" },
	strikethrough: {
		id: "strikethrough",
		label: "Strikethrough",
		icon: "strikethrough",
	},
	highlight: { id: "highlight", label: "Highlight", icon: "highlighter" },
	heading: { id: "heading", label: "Heading", icon: "heading" },
	bullet: { id: "bullet", label: "Bulleted list", icon: "list" },
	numbered: { id: "numbered", label: "Numbered list", icon: "list-ordered" },
	task: { id: "task", label: "Task", icon: "check-square" },
	quote: { id: "quote", label: "Quote", icon: "quote" },
	code: { id: "code", label: "Code", icon: "code" },
	link: { id: "link", label: "Link", icon: "link" },
	table: { id: "table", label: "Table", icon: "table" },
	clear: { id: "clear", label: "Clear formatting", icon: "remove-formatting" },
};

const SEPARATOR_BEFORE: ButtonId[] = ["heading", "quote", "clear"];

interface BarEntry {
	el: HTMLElement;
	/** Signature of what was last rendered, to skip needless rebuilds. */
	signature: string;
	observer: ResizeObserver | null;
	/** Last measured width, so layout only reruns when the width changes. */
	width: number;
}

export default class FormatBarPlugin extends Plugin {
	settings: FormatBarSettings = defaultSettings();
	private bars = new Map<MarkdownView, BarEntry>();

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addEditorCommand("toggle-bold", "Toggle bold", "bold");
		this.addEditorCommand("toggle-italic", "Toggle italic", "italic");
		this.addEditorCommand(
			"toggle-strikethrough",
			"Toggle strikethrough",
			"strikethrough",
		);
		this.addEditorCommand("toggle-highlight", "Toggle highlight", "highlight");
		for (let level = 1; level <= 6; level++) {
			this.addCommand({
				id: `set-heading-${level}`,
				name: `Set heading level ${level}`,
				editorCheckCallback: (checking, editor, ctx) =>
					this.check(checking, ctx, () => this.setHeading(editor, level)),
			});
		}
		this.addEditorCommand(
			"toggle-bullet-list",
			"Toggle bulleted list",
			"bullet",
		);
		this.addEditorCommand(
			"toggle-numbered-list",
			"Toggle numbered list",
			"numbered",
		);
		this.addEditorCommand("toggle-task", "Toggle task", "task");
		this.addEditorCommand("toggle-quote", "Toggle quote", "quote");
		this.addEditorCommand("toggle-code", "Toggle code", "code");
		this.addEditorCommand("insert-link", "Insert link", "link");
		this.addEditorCommand("insert-table", "Insert table", "table");
		this.addEditorCommand("clear-formatting", "Clear formatting", "clear");
		this.addCommand({
			id: "toggle-toolbar",
			name: "Show or hide toolbar",
			callback: () => {
				this.settings.showToolbar = !this.settings.showToolbar;
				void this.saveSettings();
				this.refreshAll();
			},
		});

		this.addSettingTab(new FormatBarSettingTab(this.app, this));

		this.registerEvent(
			this.app.workspace.on("layout-change", () => this.refreshAll()),
		);
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.refreshAll()),
		);
		this.registerDomEvent(window, "resize", () => this.layoutAll());
		this.app.workspace.onLayoutReady(() => this.refreshAll());
	}

	onunload(): void {
		this.removeAllBars();
	}

	/**
	 * Runs the action only in editing view. The command context can be a
	 * markdown view or a plain file info object (for example an embedded
	 * editor); only a full view can be in reading mode.
	 */
	private check(
		checking: boolean,
		ctx: MarkdownView | MarkdownFileInfo,
		action: () => void,
	): boolean {
		if (ctx instanceof MarkdownView && this.isReading(ctx)) return false;
		if (!checking) action();
		return true;
	}

	private addEditorCommand(
		id: string,
		name: string,
		button: Exclude<ButtonId, "heading">,
	): void {
		this.addCommand({
			id,
			name,
			editorCheckCallback: (checking, editor, ctx) =>
				this.check(checking, ctx, () => this.run(button, editor)),
		});
	}

	async loadSettings(): Promise<void> {
		const data = (await this.loadData()) as Partial<FormatBarSettings> | null;
		const defaults = defaultSettings();
		this.settings = {
			showToolbar:
				typeof data?.showToolbar === "boolean"
					? data.showToolbar
					: defaults.showToolbar,
			compact:
				typeof data?.compact === "boolean" ? data.compact : defaults.compact,
			hideInReading:
				typeof data?.hideInReading === "boolean"
					? data.hideInReading
					: defaults.hideInReading,
			buttons: normalizeButtons(data?.buttons),
		};
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/* ---------- Toolbar ---------- */

	private removeAllBars(): void {
		for (const entry of this.bars.values()) {
			entry.observer?.disconnect();
			entry.el.remove();
		}
		this.bars.clear();
	}

	private removeBar(view: MarkdownView): void {
		const entry = this.bars.get(view);
		if (!entry) return;
		entry.observer?.disconnect();
		entry.el.remove();
		this.bars.delete(view);
	}

	refreshAll(): void {
		const views: MarkdownView[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) views.push(leaf.view);
		});
		for (const view of Array.from(this.bars.keys())) {
			if (!views.includes(view)) this.removeBar(view);
		}
		for (const view of views) this.renderBar(view);
	}

	private isReading(view: MarkdownView): boolean {
		return view.getMode() === "preview";
	}

	private signature(): string {
		const buttons = this.settings.buttons
			.map((b) => `${b.id}:${b.enabled ? 1 : 0}`)
			.join(",");
		return `${buttons}|${this.settings.compact ? 1 : 0}`;
	}

	private renderBar(view: MarkdownView): void {
		const reading = this.isReading(view);
		const shouldShow =
			this.settings.showToolbar && !(this.settings.hideInReading && reading);
		if (!shouldShow) {
			this.removeBar(view);
			return;
		}
		let entry = this.bars.get(view);
		if (entry && !entry.el.isConnected) {
			this.removeBar(view);
			entry = undefined;
		}
		if (!entry) {
			const host = view.containerEl.querySelector(".view-content");
			if (!host) return;
			const el = createDiv({ cls: "format-bar" });
			el.setAttr("role", "toolbar");
			el.setAttr("aria-label", "Formatting");
			host.prepend(el);
			entry = { el, signature: "", observer: null, width: -1 };
			this.bars.set(view, entry);
			// Phones scroll the strip, so no size watching is needed there.
			if (
				typeof ResizeObserver !== "undefined" &&
				!document.body.hasClass("is-mobile")
			) {
				const created = entry;
				const observer = new ResizeObserver(() => {
					const w = created.el.clientWidth;
					if (w === created.width) return;
					this.layoutBar(created.el);
				});
				observer.observe(el);
				entry.observer = observer;
			}
		}
		const sig = this.signature();
		entry.el.toggleClass("format-bar-compact", this.settings.compact);
		// In reading view the buttons stay visible but are clearly turned off.
		entry.el.toggleClass("format-bar-readonly", reading);
		if (entry.signature !== sig || entry.el.childElementCount === 0) {
			this.fillBar(view, entry.el);
			entry.signature = sig;
		}
		this.syncDisabled(entry.el, reading);
		this.layoutBar(entry.el);
	}

	/** Marks buttons as unavailable while the note is in reading view. */
	private syncDisabled(bar: HTMLElement, reading: boolean): void {
		const title = reading ? "Switch to editing view to format text" : "";
		bar.querySelectorAll<HTMLButtonElement>(".format-bar-btn").forEach((btn) => {
			btn.disabled = reading;
			btn.setAttr("aria-disabled", reading ? "true" : "false");
			const base = btn.getAttr("aria-label") ?? "";
			if (reading) btn.setAttr("title", `${base}: ${title}`);
			else btn.setAttr("title", base);
		});
	}

	private fillBar(view: MarkdownView, bar: HTMLElement): void {
		bar.empty();
		const active = this.settings.buttons.filter((b) => b.enabled);
		if (active.length === 0) {
			bar.createDiv({
				cls: "format-bar-empty",
				text: "No buttons are turned on. Turn some on in settings.",
			});
			return;
		}
		const strip = bar.createDiv({ cls: "format-bar-strip" });
		active.forEach((state, index) => {
			const def = BUTTON_DEFS[state.id];
			if (index > 0 && SEPARATOR_BEFORE.includes(state.id)) {
				const sep = strip.createDiv({ cls: "format-bar-sep" });
				sep.dataset.sepFor = state.id;
			}
			const btn = strip.createEl("button", {
				cls: "format-bar-btn clickable-icon",
			});
			btn.type = "button";
			btn.dataset.buttonId = state.id;
			btn.setAttr("aria-label", def.label);
			btn.setAttr("title", def.label);
			setIcon(btn, def.icon);
			if (state.id === "heading") {
				btn.setAttr("aria-haspopup", "menu");
			}
			// These elements are destroyed on every rebuild, so direct listeners do not leak.
			// Keep the editor focus and selection when using a pointer.
			btn.addEventListener("mousedown", (evt) => evt.preventDefault());
			// A native button fires click for Enter and Space, so keyboard use needs no extra handler.
			btn.addEventListener("click", (evt) => {
				evt.preventDefault();
				this.handleButton(view, state.id, btn);
			});
		});
		const more = strip.createEl("button", {
			cls: "format-bar-btn format-bar-more clickable-icon",
		});
		more.type = "button";
		more.setAttr("aria-label", "More");
		more.setAttr("title", "More");
		more.setAttr("aria-haspopup", "menu");
		setIcon(more, "more-horizontal");
		more.addClass("format-bar-hidden");
		more.addEventListener("mousedown", (evt) => evt.preventDefault());
		more.addEventListener("click", (evt) => {
			evt.preventDefault();
			this.showMore(view, bar, more);
		});
	}

	private layoutAll(): void {
		for (const entry of this.bars.values()) this.layoutBar(entry.el);
	}

	/** Moves buttons that do not fit into the More menu on narrow windows. */
	private layoutBar(bar: HTMLElement): void {
		// On phones the strip scrolls sideways instead of collapsing.
		if (document.body.hasClass("is-mobile")) return;
		const strip = bar.querySelector<HTMLElement>(".format-bar-strip");
		if (!strip) return;
		const more = strip.querySelector<HTMLElement>(".format-bar-more");
		if (!more) return;
		const items = Array.from(
			strip.querySelectorAll<HTMLElement>(
				".format-bar-btn:not(.format-bar-more)",
			),
		);
		const seps = Array.from(
			strip.querySelectorAll<HTMLElement>(".format-bar-sep"),
		);

		const style = getComputedStyle(bar);
		const padding =
			(parseFloat(style.paddingLeft) || 0) +
			(parseFloat(style.paddingRight) || 0);
		const available = bar.clientWidth - padding;
		if (available <= 0) return;

		// Measure with everything visible but hold the strip invisible so the
		// temporary un-hiding does not flash on screen.
		strip.addClass("format-bar-measuring");
		items.forEach((el) => el.removeClass("format-bar-hidden"));
		seps.forEach((el) => el.removeClass("format-bar-hidden"));
		more.removeClass("format-bar-hidden");

		const gap = parseFloat(getComputedStyle(strip).columnGap) || 0;
		const sepFor = new Map<string, number>();
		for (const sep of seps) {
			const sepStyle = getComputedStyle(sep);
			const w =
				sep.offsetWidth +
				(parseFloat(sepStyle.marginLeft) || 0) +
				(parseFloat(sepStyle.marginRight) || 0) +
				gap;
			if (sep.dataset.sepFor) sepFor.set(sep.dataset.sepFor, w);
		}
		const widths = items.map((el) => {
			const id = el.dataset.buttonId ?? "";
			return el.offsetWidth + gap + (sepFor.get(id) ?? 0);
		});
		const moreWidth = more.offsetWidth + gap;
		const fit = countFitting(widths, available, moreWidth);

		more.addClass("format-bar-hidden");
		if (fit < items.length) {
			items.forEach((el, i) => {
				if (i >= fit) el.addClass("format-bar-hidden");
			});
			seps.forEach((sep) => {
				const idx = items.findIndex(
					(el) => el.dataset.buttonId === sep.dataset.sepFor,
				);
				if (idx === -1 || idx >= fit) sep.addClass("format-bar-hidden");
			});
			more.removeClass("format-bar-hidden");
		}
		strip.removeClass("format-bar-measuring");

		for (const entry of this.bars.values()) {
			if (entry.el === bar) entry.width = bar.clientWidth;
		}
	}

	private showMore(
		view: MarkdownView,
		bar: HTMLElement,
		anchor: HTMLElement,
	): void {
		const hidden = Array.from(
			bar.querySelectorAll<HTMLElement>(
				".format-bar-btn.format-bar-hidden:not(.format-bar-more)",
			),
		);
		const menu = new Menu();
		for (const el of hidden) {
			const id = el.dataset.buttonId as ButtonId | undefined;
			if (!id) continue;
			const def = BUTTON_DEFS[id];
			menu.addItem((item) => {
				item.setTitle(def.label)
					.setIcon(def.icon)
					.onClick(() => this.handleButton(view, id, anchor));
			});
		}
		const rect = anchor.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom });
	}

	private handleButton(
		view: MarkdownView,
		id: ButtonId,
		anchor: HTMLElement,
	): void {
		// Buttons are disabled in reading view; this guards against stale clicks.
		if (this.isReading(view)) return;
		const editor = view.editor;
		if (id === "heading") {
			this.showHeadingMenu(editor, anchor);
			return;
		}
		this.run(id, editor);
		// Return focus to the text after the action.
		editor.focus();
	}

	private showHeadingMenu(editor: Editor, anchor: HTMLElement): void {
		const menu = new Menu();
		for (let level = 1; level <= 6; level++) {
			menu.addItem((item) => {
				item.setTitle(`Heading ${level}`).onClick(() => {
					this.setHeading(editor, level);
					editor.focus();
				});
			});
		}
		menu.addSeparator();
		menu.addItem((item) => {
			item.setTitle("Remove heading").onClick(() => {
				this.removeHeadingFromLines(editor);
				editor.focus();
			});
		});
		const rect = anchor.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom });
	}

	/* ---------- Editing actions ---------- */

	private run(id: Exclude<ButtonId, "heading">, editor: Editor): void {
		switch (id) {
			case "bold":
			case "italic":
			case "strikethrough":
			case "highlight":
				this.wrap(editor, MARKERS[id].open, MARKERS[id].close);
				break;
			case "code":
				this.toggleCode(editor);
				break;
			case "bullet":
			case "numbered":
			case "task":
			case "quote":
				this.linePrefix(editor, id);
				break;
			case "link":
				this.insertLink(editor);
				break;
			case "table":
				this.insertTable(editor);
				break;
			case "clear":
				this.clear(editor);
				break;
		}
	}

	private wrap(editor: Editor, open: string, close: string): void {
		const selection = editor.getSelection();
		const from = editor.getCursor("from");
		const result = toggleWrap(selection, open, close);
		editor.replaceSelection(result.text);
		this.placeSelection(editor, from, result.text, result.from, result.to);
	}

	/**
	 * Code: backticks around each line of the selection. A selection that is
	 * already a fenced block has its fence removed.
	 */
	private toggleCode(editor: Editor): void {
		const selection = editor.getSelection();
		const from = editor.getCursor("from");
		if (isFencedBlock(selection)) {
			const result = toggleCodeBlock(selection);
			editor.replaceSelection(result.text);
			this.placeSelection(editor, from, result.text, result.from, result.to);
			return;
		}
		this.wrap(editor, MARKERS.code.open, MARKERS.code.close);
	}

	private placeSelection(
		editor: Editor,
		start: { line: number; ch: number },
		text: string,
		fromOffset: number,
		toOffset: number,
	): void {
		const toPos = (offset: number) => {
			const before = text.slice(0, offset);
			const parts = before.split("\n");
			const line = start.line + parts.length - 1;
			const ch =
				parts.length === 1
					? start.ch + parts[0].length
					: parts[parts.length - 1].length;
			return { line, ch };
		};
		const a = toPos(fromOffset);
		const b = toPos(toOffset);
		if (a.line === b.line && a.ch === b.ch) {
			editor.setCursor(a);
		} else {
			editor.setSelection(a, b);
		}
	}

	private selectedLineRange(editor: Editor): { start: number; end: number } {
		const from = editor.getCursor("from");
		const to = editor.getCursor("to");
		let end = to.line;
		if (to.line > from.line && to.ch === 0) end = to.line - 1;
		return { start: from.line, end };
	}

	/**
	 * Replaces whole lines and keeps the selection over the changed lines, so
	 * a second press or the next action works on the same text.
	 */
	private rewriteLines(
		editor: Editor,
		start: number,
		end: number,
		transform: (lines: string[]) => string[],
	): void {
		const lines: string[] = [];
		for (let i = start; i <= end; i++) lines.push(editor.getLine(i));
		const next = transform(lines);
		if (next.join("\n") === lines.join("\n")) return;
		const wasCursor =
			editor.getSelection().length === 0 && start === end;
		const cursor = editor.getCursor();
		const endLen = editor.getLine(end).length;
		editor.replaceRange(
			next.join("\n"),
			{ line: start, ch: 0 },
			{ line: end, ch: endLen },
		);
		const lastLine = start + next.length - 1;
		if (wasCursor) {
			const delta = next[0].length - lines[0].length;
			const ch = Math.max(0, Math.min(next[0].length, cursor.ch + delta));
			editor.setCursor({ line: start, ch });
		} else {
			editor.setSelection(
				{ line: start, ch: 0 },
				{ line: lastLine, ch: next[next.length - 1].length },
			);
		}
	}

	private linePrefix(editor: Editor, kind: LinePrefixKind): void {
		const { start, end } = this.selectedLineRange(editor);
		this.rewriteLines(editor, start, end, (lines) =>
			toggleLinePrefix(lines, kind),
		);
	}

	private setHeading(editor: Editor, level: number): void {
		const { start, end } = this.selectedLineRange(editor);
		this.rewriteLines(editor, start, end, (lines) =>
			toggleLinePrefix(lines, "heading", level),
		);
	}

	private removeHeadingFromLines(editor: Editor): void {
		const { start, end } = this.selectedLineRange(editor);
		this.rewriteLines(editor, start, end, (lines) => removeHeading(lines));
	}

	private insertLink(editor: Editor): void {
		const selection = editor.getSelection();
		const from = editor.getCursor("from");
		const result = buildLink(selection);
		editor.replaceSelection(result.text);
		this.placeSelection(editor, from, result.text, result.from, result.to);
	}

	/** Inserts a table at the cursor, on its own lines, without removing a selection. */
	private insertTable(editor: Editor): void {
		const cursor = editor.getCursor("to");
		const lineText = editor.getLine(cursor.line);
		const before = lineText.slice(0, cursor.ch);
		const after = lineText.slice(cursor.ch);
		const lead = before.trim().length > 0 ? "\n\n" : "";
		const trail = after.trim().length > 0 ? "\n\n" : "\n";
		editor.replaceRange(lead + buildTable() + trail, cursor);
		const startLine = cursor.line + (lead === "" ? 0 : 2);
		// Select the first header label so it can be typed over.
		editor.setSelection(
			{ line: startLine, ch: 2 },
			{ line: startLine, ch: 10 },
		);
	}

	/**
	 * Clears formatting on the selection. With nothing selected it clears
	 * the line the cursor is on, including a list, quote or heading prefix.
	 */
	private clear(editor: Editor): void {
		const selection = editor.getSelection();
		if (selection.length === 0) {
			const cursor = editor.getCursor();
			this.rewriteLines(editor, cursor.line, cursor.line, (lines) =>
				clearFormatting(lines.join("\n")).split("\n"),
			);
			return;
		}
		const from = editor.getCursor("from");
		const out = clearFormatting(selection);
		editor.replaceSelection(out);
		this.placeSelection(editor, from, out, 0, out.length);
	}
}

class FormatBarSettingTab extends PluginSettingTab {
	plugin: FormatBarPlugin;
	/** The reorderable list element while the buttons setting is shown. */
	private listEl: HTMLElement | null = null;

	constructor(app: App, plugin: FormatBarPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: "Show toolbar",
				desc: "Show the formatting toolbar above the editor.",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(this.plugin.settings.showToolbar).onChange(async (v) => {
							this.plugin.settings.showToolbar = v;
							await this.plugin.saveSettings();
							this.plugin.refreshAll();
						}),
					);
				},
			},
			{
				name: "Compact buttons",
				desc: "Less padding between buttons.",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(this.plugin.settings.compact).onChange(async (v) => {
							this.plugin.settings.compact = v;
							await this.plugin.saveSettings();
							this.plugin.refreshAll();
						}),
					);
				},
			},
			{
				name: "Hide in reading view",
				desc: "Hide the toolbar in reading view. When off, the toolbar stays visible there with its buttons greyed out.",
				render: (setting) => {
					setting.addToggle((t) =>
						t
							.setValue(this.plugin.settings.hideInReading)
							.onChange(async (v) => {
								this.plugin.settings.hideInReading = v;
								await this.plugin.saveSettings();
								this.plugin.refreshAll();
							}),
					);
				},
			},
			{
				type: "group",
				heading: "Buttons",
				items: [
					{
						name: "Toolbar buttons",
						desc: "Choose which buttons appear and in what order.",
						render: (setting) => {
							const list = createDiv({ cls: "format-bar-list" });
							setting.settingEl.insertAdjacentElement("afterend", list);
							this.listEl = list;
							this.renderList(list);
							return () => {
								list.remove();
								if (this.listEl === list) this.listEl = null;
							};
						},
					},
					{
						name: "Reset buttons to default",
						desc: "Restores the original order and turns every button on.",
						render: (setting) => {
							setting.addButton((b) =>
								b.setButtonText("Reset").onClick(async () => {
									this.plugin.settings.buttons = defaultButtons();
									await this.plugin.saveSettings();
									this.plugin.refreshAll();
									if (this.listEl) this.renderList(this.listEl);
								}),
							);
						},
					},
				],
			},
		];
	}

	/**
	 * Builds the reorderable list. Rows are destroyed on every render, so
	 * plain element listeners are used and nothing accumulates. Each row
	 * uses Obsidian's own Setting layout and toggle control.
	 */
	private renderList(
		list: HTMLElement,
		focusIndex?: number,
		focusDir?: "up" | "down",
	): void {
		const scroller = this.containerEl.closest<HTMLElement>(
			".vertical-tab-content",
		);
		const scrollTop = scroller ? scroller.scrollTop : 0;
		list.empty();
		const buttons = this.plugin.settings.buttons;

		buttons.forEach((state, index) => {
			const def = BUTTON_DEFS[state.id];
			const setting = new Setting(list).setName(def.label);
			setting.settingEl.addClass("format-bar-row");

			// Drag handle: only the handle starts a drag.
			const grip = createSpan({ cls: "format-bar-grip" });
			setIcon(grip, "grip-vertical");
			grip.setAttr("aria-hidden", "true");
			grip.setAttr("draggable", "true");
			const ico = createSpan({ cls: "format-bar-row-icon" });
			setIcon(ico, def.icon);
			setting.nameEl.prepend(ico);
			setting.nameEl.prepend(grip);

			setting.addExtraButton((b) => {
				b.setIcon("chevron-up")
					.setTooltip(`Move ${def.label} up`)
					.setDisabled(index === 0)
					.onClick(() => this.move(list, index, index - 1, "up"));
				b.extraSettingsEl.addClass("format-bar-move");
				b.extraSettingsEl.setAttr("aria-label", `Move ${def.label} up`);
			});
			setting.addExtraButton((b) => {
				b.setIcon("chevron-down")
					.setTooltip(`Move ${def.label} down`)
					.setDisabled(index === buttons.length - 1)
					.onClick(() => this.move(list, index, index + 1, "down"));
				b.extraSettingsEl.addClass("format-bar-move");
				b.extraSettingsEl.setAttr("aria-label", `Move ${def.label} down`);
			});
			setting.addToggle((t) =>
				t.setValue(state.enabled).onChange(async (v) => {
					state.enabled = v;
					await this.plugin.saveSettings();
					this.plugin.refreshAll();
				}),
			);

			const row = setting.settingEl;
			grip.addEventListener("dragstart", (evt) => {
				evt.dataTransfer?.setData("text/plain", String(index));
				if (evt.dataTransfer) {
					evt.dataTransfer.effectAllowed = "move";
					evt.dataTransfer.setDragImage(row, 10, 10);
				}
				row.addClass("format-bar-dragging");
			});
			grip.addEventListener("dragend", () => {
				row.removeClass("format-bar-dragging");
				this.clearDropTargets(list);
			});
			row.addEventListener("dragover", (evt) => {
				evt.preventDefault();
				row.addClass("format-bar-drop-target");
			});
			row.addEventListener("dragleave", () => {
				row.removeClass("format-bar-drop-target");
			});
			row.addEventListener("drop", (evt) => {
				evt.preventDefault();
				this.clearDropTargets(list);
				const raw = evt.dataTransfer?.getData("text/plain");
				const from = raw === undefined ? NaN : parseInt(raw, 10);
				if (Number.isNaN(from)) return;
				this.move(list, from, index);
			});
		});

		if (focusIndex !== undefined && focusDir) {
			const rows = list.querySelectorAll<HTMLElement>(".format-bar-row");
			const moves = rows[focusIndex]?.querySelectorAll<HTMLElement>(
				".format-bar-move",
			);
			if (moves) {
				const preferred = focusDir === "up" ? moves[0] : moves[1];
				const usable = (el: HTMLElement | undefined) =>
					el !== undefined && !el.hasClass("is-disabled");
				if (usable(preferred)) preferred.focus();
				else if (usable(moves[0])) moves[0].focus();
				else if (usable(moves[1])) moves[1].focus();
			}
		}
		if (scroller) scroller.scrollTop = scrollTop;
	}

	private clearDropTargets(list: HTMLElement): void {
		list
			.querySelectorAll(".format-bar-drop-target")
			.forEach((el) => el.removeClass("format-bar-drop-target"));
	}

	private move(
		list: HTMLElement,
		from: number,
		to: number,
		dir?: "up" | "down",
	): void {
		this.plugin.settings.buttons = moveItem(
			this.plugin.settings.buttons,
			from,
			to,
		);
		void this.plugin.saveSettings();
		this.plugin.refreshAll();
		this.renderList(list, dir ? to : undefined, dir);
	}
}
