import {
	Editor,
	MarkdownPostProcessorContext,
	MarkdownRenderChild,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
	TFile,
} from "obsidian";
import {
	HeadingInfo,
	TocDefaults,
	TocNode,
	TocOptions,
	buildBlock,
	buildTree,
	clampLevels,
	emptyMessage,
	extractHeadings,
	filterHeadings,
	parseOptions,
	sanitiseSettings,
} from "./logic";

type TocSettings = TocDefaults;

const DEFAULT_SETTINGS: TocSettings = {
	minLevel: 2,
	maxLevel: 4,
	title: "",
	numbered: false,
	collapse: false,
};

interface ValueSetter {
	setValue: (value: string) => unknown;
}

class TocRenderChild extends MarkdownRenderChild {
	private plugin: TableOfContentsPlugin;
	private source: string;
	private sourcePath: string;
	private timer: number | null = null;
	private renderToken = 0;

	constructor(
		containerEl: HTMLElement,
		plugin: TableOfContentsPlugin,
		source: string,
		sourcePath: string
	) {
		super(containerEl);
		this.plugin = plugin;
		this.source = source;
		this.sourcePath = sourcePath;
	}

	onload(): void {
		void this.render();
		// Fires as the user types, with the live editor text.
		this.registerEvent(
			this.plugin.app.workspace.on("editor-change", (_editor, info) => {
				if (info.file && info.file.path === this.sourcePath) this.scheduleRender();
			})
		);
		// Fires when the file changes outside the editor.
		this.registerEvent(
			this.plugin.app.vault.on("modify", (file) => {
				if (file.path === this.sourcePath) this.scheduleRender();
			})
		);
	}

	onunload(): void {
		this.renderToken++;
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
	}

	private scheduleRender(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.render();
		}, 200);
	}

	private async readNoteText(file: TFile): Promise<string> {
		const view = this.plugin.findMarkdownView(this.sourcePath);
		if (view && view.getMode() === "source") {
			return view.editor.getValue();
		}
		return this.plugin.app.vault.cachedRead(file);
	}

	private async render(): Promise<void> {
		const token = ++this.renderToken;
		const el = this.containerEl;

		const parsed = parseOptions(this.source, this.plugin.settings);
		if (!parsed.ok) {
			el.empty();
			el.addClass("toc-block");
			el.createDiv({ cls: "toc-message toc-error", text: parsed.error });
			return;
		}
		const options = parsed.options;

		const file = this.plugin.app.vault.getAbstractFileByPath(this.sourcePath);
		let text = "";
		if (file instanceof TFile) {
			text = await this.readNoteText(file);
		}
		// A newer render started while reading; drop this one.
		if (token !== this.renderToken) return;

		const all = extractHeadings(text);
		const shown = filterHeadings(all, options.minLevel, options.maxLevel);

		el.empty();
		el.addClass("toc-block");
		if (options.title.trim() !== "") {
			el.createDiv({ cls: "toc-title", text: options.title });
		}

		if (shown.length === 0) {
			el.createDiv({ cls: "toc-message", text: emptyMessage(options.minLevel, options.maxLevel) });
			return;
		}

		const tree = buildTree(shown);
		this.renderList(el, tree, options);
	}

	private renderList(parent: HTMLElement, nodes: TocNode[], options: TocOptions): void {
		const list = parent.createEl(options.numbered ? "ol" : "ul", { cls: "toc-list" });
		if (options.numbered) list.addClass("toc-numbered");
		for (const node of nodes) {
			const item = list.createEl("li", { cls: "toc-item" });
			const hasChildren = node.children.length > 0;

			const row = item.createDiv({ cls: "toc-row" });
			let childHost: HTMLElement | null = null;

			if (options.collapse && hasChildren) {
				const toggle = row.createSpan({ cls: "toc-toggle", text: "▸" });
				toggle.setAttr("role", "button");
				toggle.setAttr("tabindex", "0");
				toggle.setAttr("aria-label", "Expand or collapse");
				toggle.setAttr("aria-expanded", "false");
				const flip = (): void => {
					if (!childHost) return;
					const open = childHost.hasClass("toc-collapsed");
					childHost.toggleClass("toc-collapsed", !open);
					toggle.setText(open ? "▾" : "▸");
					toggle.setAttr("aria-expanded", open ? "true" : "false");
				};
				toggle.addEventListener("click", (evt) => {
					evt.preventDefault();
					evt.stopPropagation();
					flip();
				});
				toggle.addEventListener("keydown", (evt: KeyboardEvent) => {
					if (evt.key === "Enter" || evt.key === " ") {
						evt.preventDefault();
						evt.stopPropagation();
						flip();
					}
				});
			}

			const link = row.createEl("a", {
				cls: "toc-link",
				text: node.heading.text,
			});
			link.setAttr("role", "link");
			link.setAttr("tabindex", "0");
			const go = (): void => {
				void this.plugin.goToHeading(this.sourcePath, node.heading);
			};
			link.addEventListener("click", (evt) => {
				evt.preventDefault();
				evt.stopPropagation();
				go();
			});
			link.addEventListener("keydown", (evt: KeyboardEvent) => {
				if (evt.key === "Enter") {
					evt.preventDefault();
					evt.stopPropagation();
					go();
				}
			});

			if (hasChildren) {
				childHost = item.createDiv({ cls: "toc-children" });
				if (options.collapse) childHost.addClass("toc-collapsed");
				this.renderList(childHost, node.children, options);
			}
		}
	}
}

export default class TableOfContentsPlugin extends Plugin {
	settings: TocSettings = { ...DEFAULT_SETTINGS };

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerMarkdownCodeBlockProcessor(
			"toc",
			(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
				ctx.addChild(new TocRenderChild(el, this, source, ctx.sourcePath));
			}
		);

		this.addCommand({
			id: "insert-block",
			name: "Insert block at cursor",
			editorCallback: (editor: Editor) => {
				this.insertBlock(editor, undefined);
			},
		});

		this.addCommand({
			id: "insert-block-with-title",
			name: "Insert block with title",
			editorCallback: (editor: Editor) => {
				const title = this.settings.title.trim() !== "" ? this.settings.title : "Contents";
				this.insertBlock(editor, title);
			},
		});

		this.addCommand({
			id: "copy-block",
			name: "Copy block to clipboard",
			editorCallback: () => {
				void this.copyBlock();
			},
		});

		this.addSettingTab(new TocSettingTab(this.app, this));
	}

	onunload(): void {
		// Everything is registered through the plugin, so it is released automatically.
	}

	private insertBlock(editor: Editor, title: string | undefined): void {
		const block = buildBlock(this.settings, title);
		const cursor = editor.getCursor();
		const lineText = editor.getLine(cursor.line);
		const onBlankLine = lineText.trim() === "";
		const prefix = onBlankLine || cursor.ch === 0 ? "" : "\n\n";
		const text = prefix + block;
		editor.replaceRange(text, cursor);
		const lines = text.split("\n");
		// The text ends with a newline, so the cursor lands on the line after the block.
		editor.setCursor({ line: cursor.line + lines.length - 1, ch: 0 });
	}

	private async copyBlock(): Promise<void> {
		const block = buildBlock(this.settings);
		try {
			await navigator.clipboard.writeText(block);
			new Notice("Block copied to clipboard.");
		} catch {
			new Notice("Could not copy to the clipboard.");
		}
	}

	findMarkdownView(path: string): MarkdownView | null {
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active && active.file && active.file.path === path) return active;
		const leaves = this.app.workspace.getLeavesOfType("markdown");
		for (const leaf of leaves) {
			const v = leaf.view;
			if (v instanceof MarkdownView && v.file && v.file.path === path) return v;
		}
		return null;
	}

	async goToHeading(path: string, heading: HeadingInfo): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;

		const view = this.findMarkdownView(path);
		if (view) {
			const leaf = view.leaf;
			this.app.workspace.setActiveLeaf(leaf, { focus: true });
			// Applies to both reading view and live preview.
			leaf.setEphemeralState({ line: heading.line, scroll: heading.line });
			if (view.getMode() === "source") {
				const editor = view.editor;
				const lineCount = editor.lineCount();
				const line = Math.min(heading.line, Math.max(0, lineCount - 1));
				editor.setCursor({ line, ch: 0 });
				editor.scrollIntoView(
					{ from: { line, ch: 0 }, to: { line, ch: 0 } },
					true
				);
			}
			return;
		}

		const leaf = this.app.workspace.getLeaf(false);
		await leaf.openFile(file, { eState: { line: heading.line, scroll: heading.line } });
	}

	async loadSettings(): Promise<void> {
		const data: unknown = await this.loadData();
		this.settings = sanitiseSettings(data, DEFAULT_SETTINGS);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

class TocSettingTab extends PluginSettingTab {
	private plugin: TableOfContentsPlugin;
	private minDropdown: ValueSetter | null = null;
	private maxDropdown: ValueSetter | null = null;

	constructor(app: TableOfContentsPlugin["app"], plugin: TableOfContentsPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const levels: Record<string, string> = {
			"1": "1",
			"2": "2",
			"3": "3",
			"4": "4",
			"5": "5",
			"6": "6",
		};

		return [
			{
				type: "group",
				heading: "Defaults",
				items: [
					{
						name: "Default options",
						desc: "A block's own options override these.",
						render: () => {
							// Description only, no control.
						},
					},
					{
						name: "Minimum heading level",
						render: (setting) => {
							setting.addDropdown((dd) => {
								this.minDropdown = dd;
								dd.addOptions(levels)
									.setValue(String(this.plugin.settings.minLevel))
									.onChange(async (value) => {
										const fixed = clampLevels(
											parseInt(value, 10),
											this.plugin.settings.maxLevel,
											"min"
										);
										this.plugin.settings.minLevel = fixed.min;
										this.plugin.settings.maxLevel = fixed.max;
										if (this.maxDropdown) this.maxDropdown.setValue(String(fixed.max));
										await this.plugin.saveSettings();
									});
							});
						},
					},
					{
						name: "Maximum heading level",
						render: (setting) => {
							setting.addDropdown((dd) => {
								this.maxDropdown = dd;
								dd.addOptions(levels)
									.setValue(String(this.plugin.settings.maxLevel))
									.onChange(async (value) => {
										const fixed = clampLevels(
											this.plugin.settings.minLevel,
											parseInt(value, 10),
											"max"
										);
										this.plugin.settings.minLevel = fixed.min;
										this.plugin.settings.maxLevel = fixed.max;
										if (this.minDropdown) this.minDropdown.setValue(String(fixed.min));
										await this.plugin.saveSettings();
									});
							});
						},
					},
					{
						name: "Default title",
						render: (setting) => {
							setting.addText((text) =>
								text
									.setPlaceholder("Empty")
									.setValue(this.plugin.settings.title)
									.onChange(async (value) => {
										this.plugin.settings.title = value;
										await this.plugin.saveSettings();
									})
							);
						},
					},
					{
						name: "Numbered list",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle.setValue(this.plugin.settings.numbered).onChange(async (value) => {
									this.plugin.settings.numbered = value;
									await this.plugin.saveSettings();
								})
							);
						},
					},
					{
						name: "Collapse nested levels",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle.setValue(this.plugin.settings.collapse).onChange(async (value) => {
									this.plugin.settings.collapse = value;
									await this.plugin.saveSettings();
								})
							);
						},
					},
				],
			},
		];
	}
}
