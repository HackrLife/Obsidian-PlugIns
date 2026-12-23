import {
	App,
	Editor,
	EditorPosition,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
} from "obsidian";
import {
	DEFAULT_SETTINGS,
	PasteAsTableSettings,
	UndoRecord,
	convertClipboard,
	hasFiles,
	isInsideCodeFence,
	isInsideInlineCode,
	isInsideTableContext,
	isMinSize,
	makeUndoRecord,
	planTableInsert,
	planUndo,
	sanitizeSettings,
} from "./logic";

const NO_TABLE_MESSAGE = "Nothing in the clipboard looks like a table.";
const CANNOT_HERE_MESSAGE = "Cannot paste a table here.";
const EMPTY_CLIPBOARD_MESSAGE = "The clipboard is empty.";
const CLIPBOARD_BLOCKED_MESSAGE =
	"Could not read the clipboard. Allow clipboard access, or paste with the usual shortcut or menu instead.";
const NO_UNDO_MESSAGE = "No table paste to undo.";

export default class PasteAsTablePlugin extends Plugin {
	settings: PasteAsTableSettings = { ...DEFAULT_SETTINGS };
	private last: UndoRecord | null = null;
	private activeNotice: Notice | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		// One clean-up for whatever notice is showing when the plugin unloads.
		this.register(() => this.hideNotice());

		this.registerEvent(
			this.app.workspace.on("editor-paste", (evt, editor) => {
				this.handlePaste(evt, editor);
			})
		);

		this.addCommand({
			id: "paste-clipboard-as-table",
			name: "Paste clipboard as table",
			editorCallback: (editor) => {
				void this.pasteClipboardAsTable(editor);
			},
		});

		this.addCommand({
			id: "paste-clipboard-as-plain-text",
			name: "Paste clipboard as plain text",
			editorCallback: (editor) => {
				void this.pasteClipboardAsPlainText(editor);
			},
		});

		this.addCommand({
			id: "undo-last-table-paste",
			name: "Undo last table paste",
			editorCallback: (editor) => {
				if (!this.undoLast(editor)) {
					new Notice(NO_UNDO_MESSAGE);
				}
			},
		});

		this.addSettingTab(new PasteAsTableSettingTab(this.app, this));
	}

	onunload(): void {
		this.hideNotice();
		this.last = null;
	}

	private tableOptions(): { firstRowHeader: boolean; rightAlignNumbers: boolean } {
		return {
			firstRowHeader: this.settings.firstRowHeader,
			rightAlignNumbers: this.settings.rightAlignNumbers,
		};
	}

	private async readClipboard(): Promise<string | null> {
		try {
			return await navigator.clipboard.readText();
		} catch {
			return null;
		}
	}

	private async pasteClipboardAsTable(editor: Editor): Promise<void> {
		const text = await this.readClipboard();
		if (text === null) {
			new Notice(CLIPBOARD_BLOCKED_MESSAGE);
			return;
		}
		const table = convertClipboard(text, this.tableOptions(), this.settings.minSize);
		if (table === null) {
			new Notice(NO_TABLE_MESSAGE);
			return;
		}
		if (!this.canInsertTableHere(editor)) {
			new Notice(CANNOT_HERE_MESSAGE);
			return;
		}
		this.insertTable(editor, table, text);
	}

	private async pasteClipboardAsPlainText(editor: Editor): Promise<void> {
		const text = await this.readClipboard();
		if (text === null) {
			new Notice(CLIPBOARD_BLOCKED_MESSAGE);
			return;
		}
		if (text === "") {
			new Notice(EMPTY_CLIPBOARD_MESSAGE);
			return;
		}
		editor.replaceSelection(text);
	}

	/** False when the selection sits in a code block, inline code or a table. */
	private canInsertTableHere(editor: Editor): boolean {
		const selections = editor.listSelections();
		if (selections.length !== 1) return false;

		const lines = editor.getValue().split("\n");
		const sel = selections[0];
		const startLine = Math.min(sel.anchor.line, sel.head.line);
		const endLine = Math.max(sel.anchor.line, sel.head.line);
		for (let l = startLine; l <= endLine; l++) {
			if (isInsideCodeFence(lines, l)) return false;
			if (isInsideTableContext(lines, l)) return false;
		}
		if (
			isInsideInlineCode(lines[sel.anchor.line] ?? "", sel.anchor.ch) ||
			isInsideInlineCode(lines[sel.head.line] ?? "", sel.head.ch)
		) {
			return false;
		}
		return true;
	}

	private handlePaste(evt: ClipboardEvent, editor: Editor): void {
		if (evt.defaultPrevented) return;
		if (!this.settings.convertOnPaste) return;

		// Leave pasted files and images to the editor.
		if (hasFiles(evt.clipboardData?.files?.length ?? 0)) return;

		const text = evt.clipboardData?.getData("text/plain") ?? "";
		if (text === "") return;

		const table = convertClipboard(text, this.tableOptions(), this.settings.minSize);
		if (table === null) return;

		if (!this.canInsertTableHere(editor)) return;

		evt.preventDefault();
		this.insertTable(editor, table, text);
	}

	private activePath(): string {
		return this.app.workspace.getActiveFile()?.path ?? "";
	}

	private insertTable(editor: Editor, table: string, clipboardText: string): void {
		const doc = editor.getValue();
		const fromPos = editor.getCursor("from");
		const toPos = editor.getCursor("to");
		const start = editor.posToOffset(fromPos);
		const end = editor.posToOffset(toPos);

		const plan = planTableInsert(doc, start, end, table);
		editor.replaceRange(plan.insert, fromPos, toPos);
		editor.setCursor(editor.offsetToPos(plan.start + plan.insert.length));

		// Undo puts back what a plain paste would have written in this range.
		this.last = makeUndoRecord(plan, clipboardText, this.activePath());

		this.showNotice();
	}

	private undoLast(editor: Editor): boolean {
		const record = this.last;
		if (!record) return false;

		// Only undo in the note the table was pasted into.
		if (record.path !== this.activePath()) return false;

		const doc = editor.getValue();
		const plan = planUndo(doc, record);
		if (plan === null) {
			this.last = null;
			return false;
		}

		const from: EditorPosition = editor.offsetToPos(plan.start);
		const to: EditorPosition = editor.offsetToPos(plan.end);
		editor.replaceRange(plan.text, from, to);
		editor.setCursor(editor.offsetToPos(plan.start + plan.text.length));
		this.last = null;
		this.hideNotice();
		return true;
	}

	private showNotice(): void {
		this.hideNotice();

		const wrap = createDiv({ cls: "paste-as-table-notice" });
		wrap.createSpan({ text: "Pasted as table." });
		const action = wrap.createEl("button", {
			text: "Paste as plain text",
			cls: "paste-as-table-action",
		});

		// Registered with the plugin so it is removed on unload.
		this.registerDomEvent(action, "click", () => {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (!view || !this.undoLast(view.editor)) {
				this.hideNotice();
				new Notice(NO_UNDO_MESSAGE);
			}
		});

		const fragment = createFragment();
		fragment.appendChild(wrap);
		this.activeNotice = new Notice(fragment, this.settings.noticeSeconds * 1000);
	}

	private hideNotice(): void {
		if (this.activeNotice) {
			this.activeNotice.hide();
			this.activeNotice = null;
		}
	}

	async loadSettings(): Promise<void> {
		this.settings = sanitizeSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

class PasteAsTableSettingTab extends PluginSettingTab {
	plugin: PasteAsTablePlugin;

	constructor(app: App, plugin: PasteAsTablePlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: "Convert on paste",
				desc: "Turn pasted spreadsheet cells into a Markdown table.",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(this.plugin.settings.convertOnPaste).onChange(async (v) => {
							this.plugin.settings.convertOnPaste = v;
							await this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: "Treat first row as header",
				desc: "Use the first pasted row as the table header.",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(this.plugin.settings.firstRowHeader).onChange(async (v) => {
							this.plugin.settings.firstRowHeader = v;
							await this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: "Right-align number columns",
				desc: "Align columns that contain only numbers to the right.",
				render: (setting) => {
					setting.addToggle((t) =>
						t.setValue(this.plugin.settings.rightAlignNumbers).onChange(async (v) => {
							this.plugin.settings.rightAlignNumbers = v;
							await this.plugin.saveSettings();
						})
					);
				},
			},
			{
				name: "Notice duration",
				desc: "How long the undo notice stays visible, in seconds.",
				render: (setting) => {
					setting.addSlider((s) =>
						s
							.setLimits(2, 10, 1)
							.setValue(this.plugin.settings.noticeSeconds)
							.onChange(async (v) => {
								this.plugin.settings.noticeSeconds = v;
								await this.plugin.saveSettings();
							})
					);
				},
			},
			{
				name: "Minimum size to convert",
				desc: "Smaller pastes are inserted as plain text. A single cell, or a single line with no tab, is always plain text.",
				render: (setting) => {
					setting.addDropdown((d) =>
						d
							.addOption("2cells", "2 cells")
							.addOption("2rows", "2 rows")
							.addOption("2rows2cols", "2 rows and 2 columns")
							.setValue(this.plugin.settings.minSize)
							.onChange(async (v) => {
								if (!isMinSize(v)) return;
								this.plugin.settings.minSize = v;
								await this.plugin.saveSettings();
							})
					);
				},
			},
		];
	}
}
