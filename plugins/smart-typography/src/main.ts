import {
	App,
	Editor,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
} from "obsidian";
import { EditorState, Extension, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import {
	Rules,
	anyRuleOn,
	canTrigger,
	convertText,
	isInsideInlineCode,
	isLineProtected,
	protectedLines,
	replacementForTyped,
} from "./logic";

interface SmartTypographySettings extends Rules {
	convertAsYouType: boolean;
}

const DEFAULT_SETTINGS: SmartTypographySettings = {
	convertAsYouType: true,
	doubleQuotes: true,
	singleQuotes: true,
	enDash: true,
	ellipsis: true,
};

interface LastChange {
	/** Document offset just after the inserted replacement. */
	pos: number;
	inserted: string;
	original: string;
}

export default class SmartTypographyPlugin extends Plugin {
	settings: SmartTypographySettings = { ...DEFAULT_SETTINGS };
	private lastChange: LastChange | null = null;
	/** True while the plugin itself is dispatching a change. */
	private selfDispatch = false;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addCommand({
			id: "convert-selection",
			name: "Convert selection",
			editorCallback: (editor: Editor) => {
				this.convertSelection(editor);
			},
		});

		this.addCommand({
			id: "toggle-as-you-type",
			name: "Toggle as-you-type conversion",
			callback: () => {
				this.settings.convertAsYouType = !this.settings.convertAsYouType;
				void this.saveSettings();
				new Notice(
					this.settings.convertAsYouType
						? "As-you-type conversion is on."
						: "As-you-type conversion is off."
				);
			},
		});

		this.addSettingTab(new SmartTypographySettingTab(this.app, this));
		this.registerEditorExtension(this.buildExtension());
	}

	onunload(): void {
		this.lastChange = null;
		this.selfDispatch = false;
	}

	async loadSettings(): Promise<void> {
		const data = (await this.loadData()) as Partial<SmartTypographySettings> | null;
		this.settings = { ...DEFAULT_SETTINGS, ...(data ?? {}) };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/**
	 * True when the position sits in frontmatter, a fenced code block or an
	 * inline code span. This runs only for characters that can convert. The
	 * note is read from the top to the cursor line; when the note starts with
	 * a `---` line, the whole note is read so a closing line is seen.
	 */
	private isProtectedAt(state: EditorState, pos: number): boolean {
		const doc = state.doc;
		const line = doc.lineAt(pos);
		const startsWithRule = doc.line(1).text.trim() === "---";
		const lastLine = startsWithRule ? doc.lines : line.number;
		const lines: string[] = [];
		for (let n = 1; n <= lastLine; n++) lines.push(doc.line(n).text);
		if (isLineProtected(lines, line.number - 1)) return true;
		return isInsideInlineCode(doc.sliceString(line.from, pos));
	}

	private buildExtension(): Extension {
		const inputHandler = EditorView.inputHandler.of(
			(view, from, to, text) => {
				if (!this.settings.convertAsYouType) return false;
				// Cheap checks first: only the four trigger characters can
				// convert, so anything else returns before any line is read.
				if (text.length !== 1 || from !== to || !canTrigger(text, this.settings)) {
					this.lastChange = null;
					return false;
				}
				const state = view.state;
				if (
					state.selection.ranges.length !== 1 ||
					!state.selection.main.empty
				) {
					this.lastChange = null;
					return false;
				}
				const line = state.doc.lineAt(from);
				const before = state.doc.sliceString(line.from, from);
				const rep = replacementForTyped(text, before, this.settings);
				if (!rep) {
					this.lastChange = null;
					return false;
				}
				if (this.isProtectedAt(state, from)) {
					this.lastChange = null;
					return false;
				}
				const start = from - rep.deleteBefore;
				const end = start + rep.insert.length;
				this.selfDispatch = true;
				try {
					view.dispatch({
						changes: { from: start, to: from, insert: rep.insert },
						selection: { anchor: end },
						userEvent: "input.type",
					});
				} finally {
					this.selfDispatch = false;
				}
				this.lastChange = {
					pos: end,
					inserted: rep.insert,
					original: rep.original,
				};
				return true;
			}
		);

		const restore = (view: EditorView): boolean => {
			const change = this.lastChange;
			this.lastChange = null;
			if (!change) return false;
			const sel = view.state.selection.main;
			if (!sel.empty || sel.head !== change.pos) return false;
			const start = change.pos - change.inserted.length;
			if (start < 0) return false;
			if (view.state.doc.sliceString(start, change.pos) !== change.inserted) {
				return false;
			}
			this.selfDispatch = true;
			try {
				view.dispatch({
					changes: { from: start, to: change.pos, insert: change.original },
					selection: { anchor: start + change.original.length },
					userEvent: "delete.backward",
				});
			} finally {
				this.selfDispatch = false;
			}
			return true;
		};

		const backspaceKeymap = Prec.highest(
			keymap.of([
				{
					key: "Backspace",
					run: (view) => restore(view),
				},
			])
		);

		// Mobile keyboards report Backspace as a beforeinput event.
		const mobileBackspace = EditorView.domEventHandlers({
			beforeinput: (event, view) => {
				if (event.inputType !== "deleteContentBackward") return false;
				if (!this.lastChange) return false;
				if (restore(view)) {
					event.preventDefault();
					return true;
				}
				return false;
			},
		});

		// Any edit that is not the plugin's own, or any cursor move away from
		// the change, makes the change permanent.
		const clearOnOtherChange = EditorView.updateListener.of((update) => {
			const change = this.lastChange;
			if (!change || this.selfDispatch) return;
			if (update.docChanged) {
				this.lastChange = null;
				return;
			}
			if (update.selectionSet) {
				const sel = update.state.selection.main;
				if (sel.head !== change.pos || !sel.empty) {
					this.lastChange = null;
				}
			}
		});

		return [inputHandler, backspaceKeymap, mobileBackspace, clearOnOtherChange];
	}

	private convertSelection(editor: Editor): void {
		if (!editor.somethingSelected()) {
			new Notice("Select some text first.");
			return;
		}
		if (!anyRuleOn(this.settings)) {
			new Notice("Nothing to convert.");
			return;
		}
		const from = editor.getCursor("from");
		const to = editor.getCursor("to");
		const selected = editor.getRange(from, to);

		// Skip lines inside frontmatter or fenced code blocks. The whole note
		// is read so frontmatter that closes after the selection is seen.
		const lines: string[] = [];
		const lineCount = editor.lineCount();
		for (let i = 0; i < lineCount; i++) lines.push(editor.getLine(i));
		const flags = protectedLines(lines);
		const selLines = selected.split("\n");
		let total = 0;
		const outLines: string[] = [];
		for (let i = 0; i < selLines.length; i++) {
			const lineNo = from.line + i;
			if (flags[lineNo]) {
				outLines.push(selLines[i]);
				continue;
			}
			// Text before the selection on the first line: decides quote
			// direction and whether the selection starts inside inline code.
			const prefix = i === 0 ? editor.getLine(from.line).slice(0, from.ch) : "";
			const result = convertText(selLines[i], this.settings, prefix);
			total += result.changes;
			outLines.push(result.text);
		}

		if (total === 0) {
			new Notice("Nothing to convert.");
			return;
		}
		editor.replaceRange(outLines.join("\n"), from, to);
		new Notice(
			total === 1
				? "Converted 1 character in the selection."
				: `Converted ${total} characters in the selection.`
		);
	}
}

class SmartTypographySettingTab extends PluginSettingTab {
	plugin: SmartTypographyPlugin;

	constructor(app: App, plugin: SmartTypographyPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		let noticeEl: HTMLElement | null = null;

		const addToggle = (
			name: string,
			desc: string,
			key: keyof SmartTypographySettings
		): void => {
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addToggle((toggle) =>
					toggle.setValue(this.plugin.settings[key]).onChange(async (value) => {
						this.plugin.settings[key] = value;
						await this.plugin.saveSettings();
						if (noticeEl) this.renderNotice(noticeEl);
					})
				);
		};

		addToggle(
			"Convert as you type",
			"Replace punctuation while you type. Convert selection works either way.",
			"convertAsYouType"
		);
		addToggle(
			"Curly double quotes",
			"Turn straight double quotes into curly quotes.",
			"doubleQuotes"
		);
		addToggle(
			"Curly single quotes and apostrophes",
			"Turn straight single quotes and apostrophes into curly ones.",
			"singleQuotes"
		);
		addToggle(
			"Double hyphen to en dash",
			"Turn two hyphens in a row into an en dash.",
			"enDash"
		);
		addToggle(
			"Three dots to ellipsis",
			"Turn three dots in a row into an ellipsis character.",
			"ellipsis"
		);

		noticeEl = containerEl.createDiv({ cls: "smart-typography-empty" });
		this.renderNotice(noticeEl);
	}

	private renderNotice(el: HTMLElement): void {
		el.empty();
		if (!anyRuleOn(this.plugin.settings)) {
			el.setText("All rules are off. Nothing will be changed.");
		}
	}
}
