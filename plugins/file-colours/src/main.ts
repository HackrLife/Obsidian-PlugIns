import {
	App,
	FileView,
	Menu,
	MenuItem,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	SettingDefinitionItem,
	SettingGroupItem,
	TAbstractFile,
	TFile,
	TFolder,
	WorkspaceLeaf,
} from "obsidian";
import {
	COLOUR_KEYS,
	ColourKey,
	DEFAULT_NAMES,
	FileColoursSettings,
	clearColour,
	colourName,
	confirmClearText,
	countColours,
	describeCount,
	normaliseSettings,
	removePath,
	renamePath,
	resolveColour,
	setColour,
} from "./logic";

const DOT_CLASS = "file-colours-dot";

/** Menu items gained submenu support in Obsidian 1.x; older builds lack it. */
type MenuItemWithSubmenu = MenuItem & { setSubmenu?: () => Menu };

/** Tab header title element, present on workspace leaves but not in the typings. */
type LeafWithTabHeader = WorkspaceLeaf & {
	tabHeaderInnerTitleEl?: HTMLElement;
};

class ConfirmClearModal extends Modal {
	private count: number;
	private onConfirm: () => void;

	constructor(app: App, count: number, onConfirm: () => void) {
		super(app);
		this.count = count;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle("Clear all colours");
		contentEl.createEl("p", { text: confirmClearText(this.count) });
		const row = contentEl.createDiv({ cls: "file-colours-modal-buttons" });
		const cancel = row.createEl("button", { text: "Cancel" });
		cancel.addEventListener("click", () => this.close());
		const confirm = row.createEl("button", {
			text: "Clear all",
			cls: "mod-warning",
		});
		confirm.addEventListener("click", () => {
			this.onConfirm();
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ColourPickerModal extends Modal {
	private plugin: FileColoursPlugin;
	private path: string;
	private label: string;

	constructor(
		app: App,
		plugin: FileColoursPlugin,
		path: string,
		label: string
	) {
		super(app);
		this.plugin = plugin;
		this.path = path;
		this.label = label;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle("Set colour");
		contentEl.createEl("p", { text: this.label });
		const list = contentEl.createDiv({ cls: "file-colours-picker" });
		const current = this.plugin.settings.colours[this.path];
		for (const key of COLOUR_KEYS) {
			const row = list.createEl("button", {
				cls: "file-colours-picker-row",
			});
			if (current === key) row.addClass("is-current");
			row.createSpan({
				cls: `file-colours-swatch file-colours-${key}`,
			});
			row.createSpan({
				text: colourName(this.plugin.settings.names, key),
			});
			row.addEventListener("click", () => {
				void this.plugin.applyColour(this.path, key);
				this.close();
			});
		}
		const clear = list.createEl("button", {
			cls: "file-colours-picker-row",
		});
		clear.createSpan({ text: "Clear colour" });
		clear.addEventListener("click", () => {
			void this.plugin.removeColour(this.path);
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export default class FileColoursPlugin extends Plugin {
	settings: FileColoursSettings = normaliseSettings(null);
	private refreshTimer: number | null = null;
	private observer: MutationObserver | null = null;
	private observedEl: HTMLElement | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerEvent(
			this.app.workspace.on(
				"file-menu",
				(menu: Menu, file: TAbstractFile) => {
					this.buildMenu(menu, file);
				}
			)
		);

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				const next = renamePath(
					this.settings.colours,
					oldPath,
					file.path
				);
				if (next !== this.settings.colours) {
					this.settings.colours = next;
					void this.saveSettings();
				}
				this.scheduleRefresh();
			})
		);

		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				const next = removePath(this.settings.colours, file.path);
				if (countColours(next) !== countColours(this.settings.colours)) {
					this.settings.colours = next;
					void this.saveSettings();
				}
				this.scheduleRefresh();
			})
		);

		this.registerEvent(
			this.app.vault.on("create", () => this.scheduleRefresh())
		);

		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.attachObserver();
				this.scheduleRefresh();
			})
		);
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () =>
				this.scheduleRefresh()
			)
		);
		this.registerEvent(
			this.app.workspace.on("file-open", () => this.scheduleRefresh())
		);

		this.addCommand({
			id: "set-colour-current-file",
			name: "Set colour for current file",
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) {
					new ColourPickerModal(
						this.app,
						this,
						file.path,
						file.name
					).open();
				}
				return true;
			},
		});

		this.addCommand({
			id: "clear-colour-current-file",
			name: "Clear colour for current file",
			checkCallback: (checking: boolean) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!this.settings.colours[file.path]) return false;
				if (!checking) void this.removeColour(file.path);
				return true;
			},
		});

		this.addCommand({
			id: "clear-all-colours",
			name: "Clear all colours",
			callback: () => this.confirmClearAll(),
		});

		this.addCommand({
			id: "toggle-tab-dots",
			name: "Show colour dots on tabs (toggle)",
			callback: async () => {
				this.settings.showOnTabs = !this.settings.showOnTabs;
				await this.saveSettings();
				this.refreshAll();
				new Notice(
					this.settings.showOnTabs
						? "Colour dots on tabs are on"
						: "Colour dots on tabs are off"
				);
			},
		});

		this.addSettingTab(new FileColoursSettingTab(this.app, this));

		this.app.workspace.onLayoutReady(() => {
			this.attachObserver();
			this.refreshAll();
		});
	}

	onunload(): void {
		if (this.refreshTimer !== null) {
			window.clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
		this.detachObserver();
		this.removeAllDots();
	}

	async loadSettings(): Promise<void> {
		this.settings = normaliseSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	private attachObserver(): void {
		const leaves = this.app.workspace.getLeavesOfType("file-explorer");
		const target = leaves.length > 0 ? leaves[0].view.containerEl : null;
		if (target === this.observedEl) return;
		this.detachObserver();
		if (!target) return;
		this.observer = new MutationObserver(() => this.scheduleRefresh());
		this.observer.observe(target, { childList: true, subtree: true });
		this.observedEl = target;
	}

	private detachObserver(): void {
		if (this.observer) {
			this.observer.disconnect();
			this.observer = null;
		}
		this.observedEl = null;
	}

	private buildMenu(menu: Menu, file: TAbstractFile): void {
		const path = file.path;
		if (path === "" || path === "/") return;
		menu.addSeparator();
		menu.addItem((item: MenuItemWithSubmenu) => {
			item.setTitle("Set colour").setIcon("palette");
			if (typeof item.setSubmenu === "function") {
				const submenu = item.setSubmenu();
				for (const key of COLOUR_KEYS) {
					submenu.addItem((colourItem) => {
						colourItem
							.setTitle(colourName(this.settings.names, key))
							.setChecked(this.settings.colours[path] === key)
							.onClick(() => {
								void this.applyColour(path, key);
							});
					});
				}
			} else {
				item.onClick(() => {
					new ColourPickerModal(
						this.app,
						this,
						path,
						file.name
					).open();
				});
			}
		});
		if (this.settings.colours[path]) {
			menu.addItem((item) => {
				item.setTitle("Clear colour")
					.setIcon("eraser")
					.onClick(() => {
						void this.removeColour(path);
					});
			});
		}
	}

	async applyColour(path: string, key: ColourKey): Promise<void> {
		this.settings.colours = setColour(this.settings.colours, path, key);
		await this.saveSettings();
		this.refreshAll();
		const name = this.displayName(path);
		new Notice(`${name} is now ${colourName(this.settings.names, key)}`);
	}

	async removeColour(path: string): Promise<void> {
		this.settings.colours = clearColour(this.settings.colours, path);
		await this.saveSettings();
		this.refreshAll();
	}

	confirmClearAll(onDone?: () => void): void {
		const count = countColours(this.settings.colours);
		new ConfirmClearModal(this.app, count, () => {
			this.settings.colours = {};
			void this.saveSettings().then(() => {
				this.refreshAll();
				if (onDone) onDone();
			});
		}).open();
	}

	private displayName(path: string): string {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) return file.basename;
		if (file instanceof TFolder) return file.name;
		const index = path.lastIndexOf("/");
		return index === -1 ? path : path.slice(index + 1);
	}

	scheduleRefresh(): void {
		if (this.refreshTimer !== null) return;
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			this.refreshAll();
		}, 60);
	}

	refreshAll(): void {
		this.refreshExplorer();
		this.refreshTabs();
	}

	private makeDot(key: ColourKey): HTMLElement {
		const dot = createSpan({
			cls: `${DOT_CLASS} file-colours-${key}`,
		});
		const label = colourName(this.settings.names, key);
		dot.setAttribute("title", label);
		dot.setAttribute("aria-label", label);
		return dot;
	}

	private applyDot(host: HTMLElement, path: string): void {
		const existing = host.querySelector(`:scope > .${DOT_CLASS}`);
		const key = resolveColour(
			this.settings.colours,
			path,
			this.settings.inheritFromFolder
		);
		if (!key) {
			if (existing) existing.remove();
			return;
		}
		const label = colourName(this.settings.names, key);
		if (
			existing &&
			existing.classList.contains(`file-colours-${key}`) &&
			existing.getAttribute("title") === label
		) {
			return;
		}
		if (existing) existing.remove();
		host.prepend(this.makeDot(key));
	}

	private refreshExplorer(): void {
		// Pause the observer so our own DOM changes do not trigger another refresh.
		const observer = this.observer;
		const target = this.observedEl;
		if (observer) observer.disconnect();
		const leaves = this.app.workspace.getLeavesOfType("file-explorer");
		for (const leaf of leaves) {
			const container = leaf.view.containerEl;
			const titles = container.querySelectorAll<HTMLElement>(
				".nav-file-title, .nav-folder-title"
			);
			titles.forEach((title) => {
				const path = title.getAttribute("data-path");
				const content = title.querySelector<HTMLElement>(
					":scope > .nav-file-title-content, :scope > .nav-folder-title-content"
				);
				if (!path || !content) return;
				if (!this.settings.showInExplorer) {
					const existing = content.querySelector(
						`:scope > .${DOT_CLASS}`
					);
					if (existing) existing.remove();
					return;
				}
				this.applyDot(content, path);
			});
		}
		if (observer && target) {
			observer.observe(target, { childList: true, subtree: true });
		}
	}

	private refreshTabs(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const header = (leaf as LeafWithTabHeader).tabHeaderInnerTitleEl;
			if (!header) return;
			const view = leaf.view;
			const file = view instanceof FileView ? view.file : null;
			if (!this.settings.showOnTabs || !file) {
				const existing = header.querySelector(`:scope > .${DOT_CLASS}`);
				if (existing) existing.remove();
				return;
			}
			this.applyDot(header, file.path);
		});
	}

	private removeAllDots(): void {
		document.querySelectorAll(`.${DOT_CLASS}`).forEach((el) => el.remove());
	}
}

class FileColoursSettingTab extends PluginSettingTab {
	private plugin: FileColoursPlugin;

	constructor(app: App, plugin: FileColoursPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const count = countColours(this.plugin.settings.colours);

		const nameItems: SettingGroupItem[] = COLOUR_KEYS.map((key) => ({
			name: DEFAULT_NAMES[key],
			render: (setting) => {
				setting.nameEl.prepend(
					createSpan({
						cls: `file-colours-swatch file-colours-${key}`,
					})
				);
				setting.addText((text) =>
					text
						.setPlaceholder(DEFAULT_NAMES[key])
						.setValue(this.plugin.settings.names[key])
						.onChange(async (value) => {
							const trimmed = value.trim();
							this.plugin.settings.names[key] =
								trimmed === "" ? DEFAULT_NAMES[key] : trimmed;
							await this.plugin.saveSettings();
							this.plugin.refreshAll();
						})
				);
			},
		}));

		return [
			{
				name: "Show dots in file explorer",
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle
							.setValue(this.plugin.settings.showInExplorer)
							.onChange(async (value) => {
								this.plugin.settings.showInExplorer = value;
								await this.plugin.saveSettings();
								this.plugin.refreshAll();
							})
					);
				},
			},
			{
				name: "Show dots on tabs",
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle
							.setValue(this.plugin.settings.showOnTabs)
							.onChange(async (value) => {
								this.plugin.settings.showOnTabs = value;
								await this.plugin.saveSettings();
								this.plugin.refreshAll();
							})
					);
				},
			},
			{
				name: "Folder colour applies to files inside",
				desc: "Files inherit the dot of their folder.",
				render: (setting) => {
					setting.addToggle((toggle) =>
						toggle
							.setValue(this.plugin.settings.inheritFromFolder)
							.onChange(async (value) => {
								this.plugin.settings.inheritFromFolder = value;
								await this.plugin.saveSettings();
								this.plugin.refreshAll();
							})
					);
				},
			},
			{
				type: "group",
				heading: "Colour names",
				items: nameItems,
			},
			{
				name: "Clear all colours",
				desc: describeCount(count),
				render: (setting) => {
					setting.addButton((button) =>
						button
							.setButtonText("Clear all")
							.setDestructive()
							.setDisabled(count === 0)
							.onClick(() => {
								this.plugin.confirmClearAll(() => this.update());
							})
					);
				},
			},
		];
	}
}
