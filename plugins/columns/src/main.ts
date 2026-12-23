import {
	App,
	Editor,
	MarkdownPostProcessorContext,
	MarkdownRenderChild,
	MarkdownRenderer,
	Notice,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
} from "obsidian";
import {
	ColumnsSettings,
	DEFAULT_SETTINGS,
	MSG_EMPTY,
	buildBlock,
	clampStackWidth,
	containsColumnsFence,
	convertSelection,
	firstColumnOffset,
	gapValue,
	gridTemplate,
	isEmptyBlock,
	normaliseGap,
	parseBlock,
	placeOnOwnLines,
} from "./logic";

class ColumnsRenderChild extends MarkdownRenderChild {
	private observer: ResizeObserver | null = null;

	constructor(
		containerEl: HTMLElement,
		private plugin: ColumnsPlugin,
		private source: string,
		private sourcePath: string,
	) {
		super(containerEl);
	}

	onload(): void {
		this.plugin.blocks.add(this);
		this.render();
		this.observer = new ResizeObserver(() => this.applyStacking());
		this.observer.observe(this.containerEl);
	}

	onunload(): void {
		this.plugin.blocks.delete(this);
		if (this.observer) {
			this.observer.disconnect();
			this.observer = null;
		}
	}

	render(): void {
		const settings = this.plugin.settings;
		const el = this.containerEl;
		el.empty();
		el.addClass("columns-block");
		el.toggleClass("columns-divider", settings.showDivider);
		el.removeClass("columns-gap-small", "columns-gap-medium", "columns-gap-large");
		el.addClass(`columns-gap-${settings.gap}`);

		const parsed = parseBlock(this.source, settings.defaultRatio);

		for (const note of parsed.notes) {
			el.createDiv({ cls: "columns-note", text: note });
		}

		if (isEmptyBlock(parsed.columns)) {
			el.createDiv({ cls: "columns-note", text: MSG_EMPTY });
			return;
		}

		const grid = el.createDiv({ cls: "columns-grid" });
		grid.setCssProps({
			"--columns-template": gridTemplate(parsed.columns.length, parsed.ratio),
			"--columns-gap": gapValue(settings.gap),
		});
		for (const text of parsed.columns) {
			const col = grid.createDiv({ cls: "columns-col" });
			void this.renderColumn(text, col);
		}
		this.applyStacking();
	}

	private async renderColumn(text: string, col: HTMLElement): Promise<void> {
		try {
			await MarkdownRenderer.render(
				this.plugin.app,
				text,
				col,
				this.sourcePath,
				this,
			);
		} catch {
			col.empty();
			col.setText(text);
		}
	}

	applyStacking(): void {
		const el = this.containerEl;
		if (!el.isConnected) return;
		const width = el.getBoundingClientRect().width;
		const limit = this.plugin.settings.stackWidth;
		el.toggleClass("columns-stacked", width > 0 && width < limit);
	}
}

export default class ColumnsPlugin extends Plugin {
	settings: ColumnsSettings = { ...DEFAULT_SETTINGS };
	blocks: Set<ColumnsRenderChild> = new Set();

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerMarkdownCodeBlockProcessor(
			"columns",
			(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
				ctx.addChild(new ColumnsRenderChild(el, this, source, ctx.sourcePath));
			},
		);

		this.addCommand({
			id: "insert-two-columns",
			name: "Insert two columns",
			editorCallback: (editor: Editor) => {
				this.insertBlock(editor, 2, this.settings.defaultRatio);
			},
		});

		this.addCommand({
			id: "insert-three-columns",
			name: "Insert three columns",
			editorCallback: (editor: Editor) => {
				this.insertBlock(editor, 3, this.settings.defaultRatio);
			},
		});

		this.addCommand({
			id: "insert-two-columns-2-1",
			name: "Insert two columns (2:1)",
			editorCallback: (editor: Editor) => {
				this.insertBlock(editor, 2, "2:1");
			},
		});

		this.addCommand({
			id: "convert-selection",
			name: "Convert selection to columns",
			editorCheckCallback: (checking: boolean, editor: Editor) => {
				const selection = editor.getSelection();
				if (selection === "") return false;
				if (!checking) {
					if (containsColumnsFence(selection)) {
						new Notice("The selection already contains a columns block.");
						return true;
					}
					this.convertSelectionInEditor(editor, selection);
				}
				return true;
			},
		});

		this.addSettingTab(new ColumnsSettingTab(this.app, this));
	}

	onunload(): void {
		this.blocks.clear();
	}

	private convertSelectionInEditor(editor: Editor, selection: string): void {
		const from = editor.getCursor("from");
		const to = editor.getCursor("to");
		const before = editor.getRange({ line: from.line, ch: 0 }, from);
		const after = editor.getRange(to, { line: to.line, ch: editor.getLine(to.line).length });
		const block = convertSelection(selection, this.settings.defaultRatio);
		editor.replaceSelection(placeOnOwnLines(block, before, after));
	}

	private insertBlock(editor: Editor, count: number, ratio: string): void {
		const text = buildBlock(count, ratio);
		const cursor = editor.getCursor();
		const line = editor.getLine(cursor.line);
		const lead = line.trim() === "" ? "" : "\n";
		// A non-empty line gets a line break first, so the block starts on its own line.
		const at = lead === "" ? { line: cursor.line, ch: 0 } : { line: cursor.line, ch: line.length };
		editor.replaceRange(lead + text + "\n", at);
		const startLine = cursor.line + (lead === "" ? 0 : 1);
		editor.setCursor({ line: startLine + firstColumnOffset(text), ch: 0 });
	}

	async loadSettings(): Promise<void> {
		const data = (await this.loadData()) as Partial<ColumnsSettings> | null;
		const merged: ColumnsSettings = { ...DEFAULT_SETTINGS, ...(data ?? {}) };
		merged.stackWidth = clampStackWidth(merged.stackWidth);
		merged.gap = normaliseGap(merged.gap);
		merged.showDivider = Boolean(merged.showDivider);
		merged.defaultRatio = typeof merged.defaultRatio === "string" ? merged.defaultRatio : "";
		this.settings = merged;
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		for (const block of this.blocks) {
			block.render();
		}
	}
}

class ColumnsSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: ColumnsPlugin) {
		super(app, plugin);
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				heading: "Layout",
				items: [
					{
						name: "Stack columns below width",
						desc: "Columns stack into one when the block is narrower than this many pixels.",
						render: (setting) => {
							setting.addSlider((slider) =>
								slider
									.setLimits(400, 900, 10)
									.setValue(this.plugin.settings.stackWidth)
									.onChange(async (value) => {
										this.plugin.settings.stackWidth = clampStackWidth(value);
										await this.plugin.saveSettings();
									}),
							);
						},
					},
					{
						name: "Gap between columns",
						render: (setting) => {
							setting.addDropdown((dropdown) =>
								dropdown
									.addOption("small", "Small")
									.addOption("medium", "Medium")
									.addOption("large", "Large")
									.setValue(this.plugin.settings.gap)
									.onChange(async (value) => {
										this.plugin.settings.gap = normaliseGap(value);
										await this.plugin.saveSettings();
									}),
							);
						},
					},
					{
						name: "Show a thin divider line between columns",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle
									.setValue(this.plugin.settings.showDivider)
									.onChange(async (value) => {
										this.plugin.settings.showDivider = value;
										await this.plugin.saveSettings();
									}),
							);
						},
					},
					{
						name: "Default ratio for new blocks",
						desc: "For example 2:1. Leave empty for equal widths.",
						render: (setting) => {
							setting.addText((text) =>
								text
									.setPlaceholder("Equal widths")
									.setValue(this.plugin.settings.defaultRatio)
									.onChange(async (value) => {
										this.plugin.settings.defaultRatio = value.trim();
										await this.plugin.saveSettings();
									}),
							);
						},
					},
				],
			},
		];
	}
}
