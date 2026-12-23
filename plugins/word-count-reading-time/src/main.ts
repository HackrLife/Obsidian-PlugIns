import {
	App,
	Editor,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
	TFile,
	debounce,
} from "obsidian";
import { EditorView, ViewUpdate } from "@codemirror/view";
import {
	CountOptions,
	DEFAULT_READING_SPEED,
	TextStats,
	computeNoteStats,
	computeStats,
	formatNumber,
	formatReadingTime,
	formatStatus,
	formatWords,
	parseReadingSpeedInput,
	sanitizeReadingSpeed,
} from "./logic";

interface WordCountSettings {
	showReadingTime: boolean;
	showCharacters: boolean;
	readingSpeed: number;
	countCode: boolean;
	countFrontMatter: boolean;
	countComments: boolean;
}

const DEFAULT_SETTINGS: WordCountSettings = {
	showReadingTime: true,
	showCharacters: false,
	readingSpeed: DEFAULT_READING_SPEED,
	countCode: false,
	countFrontMatter: false,
	countComments: false,
};

interface Snapshot {
	title: string;
	note: TextStats;
	selection: TextStats | null;
}

interface NoteCache {
	path: string;
	text: string;
	optionsKey: string;
	stats: TextStats;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

export default class WordCountPlugin extends Plugin {
	settings: WordCountSettings = { ...DEFAULT_SETTINGS };
	private statusEl: HTMLElement | null = null;
	private popoverEl: HTMLElement | null = null;
	private popoverAbort: AbortController | null = null;
	private lastView: MarkdownView | null = null;
	private cache: NoteCache | null = null;
	private lastSnapshot: Snapshot | null = null;

	// Text edits can be expensive on large notes, so they wait for a typing pause.
	private scheduleTextUpdate = debounce(() => this.updateStatus(), 250, true);

	async onload(): Promise<void> {
		await this.loadSettings();

		this.statusEl = this.addStatusBarItem();
		this.statusEl.addClass("wcrt-status");
		this.statusEl.setAttribute("role", "button");
		this.statusEl.setAttribute("tabindex", "0");
		this.statusEl.setAttribute("aria-label", "Word count details");
		this.statusEl.hide();

		this.registerDomEvent(this.statusEl, "click", () => this.togglePopover());
		this.registerDomEvent(this.statusEl, "keydown", (evt: KeyboardEvent) => {
			if (evt.key === "Enter" || evt.key === " ") {
				evt.preventDefault();
				this.togglePopover();
			}
		});

		this.addCommand({
			id: "show-details",
			name: "Show word count details",
			checkCallback: (checking: boolean) => {
				if (!this.getTargetView()) return false;
				if (!checking) this.openPopover();
				return true;
			},
		});

		this.addCommand({
			id: "toggle-reading-time",
			name: "Toggle reading time in status bar",
			callback: async () => {
				this.settings.showReadingTime = !this.settings.showReadingTime;
				await this.saveSettings();
				this.updateStatus();
			},
		});

		this.addCommand({
			id: "copy-word-count",
			name: "Copy word count of current note",
			editorCallback: async (editor: Editor) => {
				const stats = computeNoteStats(editor.getValue(), this.countOptions());
				const text = formatWords(stats.words);
				try {
					await navigator.clipboard.writeText(text);
					new Notice(`Copied: ${text}`);
				} catch {
					new Notice("Could not copy to the clipboard.");
				}
			},
		});

		this.addSettingTab(new WordCountSettingTab(this.app, this));

		// Selection changes are reported by the editor itself, so they are
		// immediate and reliable on desktop and mobile.
		this.registerEditorExtension(
			EditorView.updateListener.of((update: ViewUpdate) => {
				if (update.docChanged) {
					this.scheduleTextUpdate();
				} else if (update.selectionSet) {
					this.updateStatus();
				}
			})
		);

		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.updateStatus()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.updateStatus()));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.updateStatus()));
		this.registerEvent(this.app.workspace.on("editor-change", () => this.scheduleTextUpdate()));

		this.app.workspace.onLayoutReady(() => this.updateStatus());
	}

	onunload(): void {
		this.closePopover(false);
		this.statusEl?.remove();
		this.statusEl = null;
		this.lastView = null;
		this.cache = null;
	}

	private countOptions(): CountOptions {
		return {
			countCode: this.settings.countCode,
			countFrontMatter: this.settings.countFrontMatter,
			countComments: this.settings.countComments,
		};
	}

	private optionsKey(): string {
		const o = this.countOptions();
		return `${o.countCode ? 1 : 0}${o.countFrontMatter ? 1 : 0}${o.countComments ? 1 : 0}`;
	}

	/**
	 * Returns the markdown view the counts should describe. The most recently
	 * active leaf in the main area decides: if it holds a note, that note is
	 * used even while a sidebar has focus; if it holds a non-text file (image,
	 * PDF), there is no target and the status item hides.
	 */
	private getTargetView(): MarkdownView | null {
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active && active.file) {
			this.lastView = active;
			return active;
		}
		const recent = this.app.workspace.getMostRecentLeaf();
		if (recent) {
			const view = recent.view;
			if (view instanceof MarkdownView && view.file) {
				this.lastView = view;
				return view;
			}
		}
		this.lastView = null;
		return null;
	}

	private noteStats(file: TFile, text: string): TextStats {
		const key = this.optionsKey();
		if (
			this.cache &&
			this.cache.path === file.path &&
			this.cache.optionsKey === key &&
			this.cache.text === text
		) {
			return this.cache.stats;
		}
		const stats = computeNoteStats(text, this.countOptions());
		this.cache = { path: file.path, text, optionsKey: key, stats };
		return stats;
	}

	private getSnapshot(): Snapshot | null {
		const view = this.getTargetView();
		if (!view || !view.file) return null;
		const editor = view.editor;
		const note = this.noteStats(view.file, editor.getValue());
		let selection: TextStats | null = null;
		const selected = editor.getSelection();
		if (selected && selected.trim().length > 0) {
			selection = computeStats(selected);
		}
		return { title: view.file.basename, note, selection };
	}

	private updateStatus(): void {
		if (!this.statusEl) return;
		const snapshot = this.getSnapshot();
		this.lastSnapshot = snapshot;
		if (!snapshot) {
			this.statusEl.hide();
			if (this.popoverEl) this.closePopover(false);
			return;
		}
		this.statusEl.show();
		this.statusEl.setText(
			formatStatus(snapshot.note, snapshot.selection, {
				showReadingTime: this.settings.showReadingTime,
				showCharacters: this.settings.showCharacters,
				wordsPerMinute: this.settings.readingSpeed,
			})
		);
		if (this.popoverEl) {
			this.renderPopover(this.popoverEl, snapshot);
			this.positionPopover(this.popoverEl);
		}
	}

	private togglePopover(): void {
		if (this.popoverEl) {
			this.closePopover(true);
		} else {
			this.openPopover();
		}
	}

	private openPopover(): void {
		if (!this.statusEl) return;
		const snapshot = this.getSnapshot();
		if (!snapshot) return;
		this.statusEl.show();
		this.closePopover(false);
		this.lastSnapshot = snapshot;

		const pop = document.body.createDiv({ cls: "wcrt-popover" });
		pop.setAttribute("role", "dialog");
		pop.setAttribute("aria-label", "Word count details");
		pop.setAttribute("tabindex", "-1");
		this.popoverEl = pop;
		this.renderPopover(pop, snapshot);
		this.positionPopover(pop);
		pop.focus();

		const abort = new AbortController();
		this.popoverAbort = abort;
		const opts = { capture: true, signal: abort.signal };

		document.addEventListener(
			"keydown",
			(evt: KeyboardEvent) => {
				if (evt.key === "Escape") {
					evt.preventDefault();
					evt.stopPropagation();
					this.closePopover(true);
				}
			},
			opts
		);

		const onPointer = (evt: Event) => {
			const target = evt.target;
			if (!(target instanceof Node)) return;
			if (pop.contains(target)) return;
			if (this.statusEl && this.statusEl.contains(target)) return;
			this.closePopover(false);
		};
		document.addEventListener("mousedown", onPointer, opts);
		document.addEventListener("touchstart", onPointer, opts);
		window.addEventListener(
			"resize",
			() => {
				if (this.popoverEl) this.positionPopover(this.popoverEl);
			},
			{ signal: abort.signal }
		);
	}

	private closePopover(returnFocus: boolean): void {
		if (this.popoverAbort) {
			this.popoverAbort.abort();
			this.popoverAbort = null;
		}
		if (this.popoverEl) {
			this.popoverEl.remove();
			this.popoverEl = null;
			if (returnFocus && this.statusEl && this.statusEl.isShown()) {
				this.statusEl.focus();
			}
		}
	}

	private positionPopover(pop: HTMLElement): void {
		const margin = 8;
		const width = pop.offsetWidth;
		const height = pop.offsetHeight;
		const anchor = this.statusEl ? this.statusEl.getBoundingClientRect() : null;
		const anchorVisible = anchor !== null && anchor.width > 0 && anchor.height > 0;

		let left: number;
		let top: number;
		if (anchor && anchorVisible) {
			left = anchor.right - width;
			top = anchor.top - height - margin;
			if (top < margin) top = anchor.bottom + margin;
		} else {
			// The status bar item is not visible (for example on mobile), so
			// the popover is centred near the bottom of the window instead.
			left = (window.innerWidth - width) / 2;
			top = window.innerHeight - height - 64;
		}
		left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
		top = Math.max(margin, Math.min(top, window.innerHeight - height - margin));
		pop.style.left = `${Math.round(left)}px`;
		pop.style.top = `${Math.round(top)}px`;
	}

	private renderPopover(pop: HTMLElement, snapshot: Snapshot): void {
		pop.empty();
		pop.createDiv({ cls: "wcrt-title", text: snapshot.title });

		const addRow = (label: string, value: string) => {
			const row = pop.createDiv({ cls: "wcrt-row" });
			row.createSpan({ text: label });
			row.createEl("strong", { text: value });
		};

		addRow("Words", formatNumber(snapshot.note.words));
		addRow("Characters", formatNumber(snapshot.note.characters));
		addRow("Characters (no spaces)", formatNumber(snapshot.note.charactersNoSpaces));
		addRow("Reading time", formatReadingTime(snapshot.note.words, this.settings.readingSpeed));

		const footer = pop.createDiv({ cls: "wcrt-footer" });
		const speed = `at ${formatNumber(this.settings.readingSpeed)} words per minute`;
		if (snapshot.selection && snapshot.selection.words > 0) {
			footer.setText(`Selection: ${formatWords(snapshot.selection.words)} · ${speed}`);
		} else {
			footer.setText(speed.charAt(0).toUpperCase() + speed.slice(1));
		}
	}

	async loadSettings(): Promise<void> {
		const data: unknown = await this.loadData();
		const stored: Partial<WordCountSettings> = {};
		if (isRecord(data)) {
			if (typeof data.showReadingTime === "boolean") stored.showReadingTime = data.showReadingTime;
			if (typeof data.showCharacters === "boolean") stored.showCharacters = data.showCharacters;
			if (typeof data.countCode === "boolean") stored.countCode = data.countCode;
			if (typeof data.countFrontMatter === "boolean") stored.countFrontMatter = data.countFrontMatter;
			if (typeof data.countComments === "boolean") stored.countComments = data.countComments;
			if (data.readingSpeed !== undefined) stored.readingSpeed = sanitizeReadingSpeed(data.readingSpeed);
		}
		this.settings = Object.assign({}, DEFAULT_SETTINGS, stored);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	refresh(): void {
		this.updateStatus();
	}
}

class WordCountSettingTab extends PluginSettingTab {
	plugin: WordCountPlugin;

	constructor(app: App, plugin: WordCountPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				heading: "Display",
				items: [
					{
						name: "Show reading time in status bar",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle.setValue(this.plugin.settings.showReadingTime).onChange(async (value) => {
									this.plugin.settings.showReadingTime = value;
									await this.plugin.saveSettings();
									this.plugin.refresh();
								})
							);
						},
					},
					{
						name: "Show character count in status bar",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle.setValue(this.plugin.settings.showCharacters).onChange(async (value) => {
									this.plugin.settings.showCharacters = value;
									await this.plugin.saveSettings();
									this.plugin.refresh();
								})
							);
						},
					},
				],
			},
			{
				type: "group",
				heading: "Counting",
				items: [
					{
						name: "Reading speed",
						desc: "Words per minute.",
						render: (setting) => {
							const errorEl = setting.descEl.createDiv({ cls: "wcrt-error" });
							let inputEl: HTMLInputElement | null = null;
							let onBlur: (() => void) | null = null;
							setting.addText((text) => {
								inputEl = text.inputEl;
								text.inputEl.type = "number";
								text.inputEl.min = "1";
								text.setPlaceholder(String(DEFAULT_READING_SPEED));
								text.setValue(String(this.plugin.settings.readingSpeed));
								text.onChange(async (value) => {
									const parsed = parseReadingSpeedInput(value);
									if (parsed === null) {
										// Keep the last valid speed while the user is still typing.
										errorEl.setText("Enter a number above 0.");
										return;
									}
									errorEl.setText("");
									this.plugin.settings.readingSpeed = parsed;
									await this.plugin.saveSettings();
									this.plugin.refresh();
								});
								onBlur = () => {
									void (async () => {
										if (parseReadingSpeedInput(text.inputEl.value) === null) {
											this.plugin.settings.readingSpeed = DEFAULT_READING_SPEED;
											text.setValue(String(DEFAULT_READING_SPEED));
											await this.plugin.saveSettings();
											this.plugin.refresh();
										}
										errorEl.setText("");
									})();
								};
								text.inputEl.addEventListener("blur", onBlur);
							});
							return () => {
								if (inputEl && onBlur) {
									inputEl.removeEventListener("blur", onBlur);
								}
							};
						},
					},
					{
						name: "Count words in code blocks",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle.setValue(this.plugin.settings.countCode).onChange(async (value) => {
									this.plugin.settings.countCode = value;
									await this.plugin.saveSettings();
									this.plugin.refresh();
								})
							);
						},
					},
					{
						name: "Count words in front matter",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle.setValue(this.plugin.settings.countFrontMatter).onChange(async (value) => {
									this.plugin.settings.countFrontMatter = value;
									await this.plugin.saveSettings();
									this.plugin.refresh();
								})
							);
						},
					},
					{
						name: "Count words in comments (%% %%)",
						render: (setting) => {
							setting.addToggle((toggle) =>
								toggle.setValue(this.plugin.settings.countComments).onChange(async (value) => {
									this.plugin.settings.countComments = value;
									await this.plugin.saveSettings();
									this.plugin.refresh();
								})
							);
						},
					},
				],
			},
		];
	}
}
