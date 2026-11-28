// Minimal stand-in for the obsidian module so build/main.js can be loaded in Node for tests.
"use strict";
const Module = require("module");
const path = require("path");
const moment = require(require.resolve("moment", { paths: [path.join(__dirname, "..", "node_modules", "obsidian")] }));

class Base {
	constructor(app) {
		this.app = app;
	}
}
const stub = {
	App: Base,
	Editor: Base,
	Component: Base,
	ItemView: Base,
	WorkspaceLeaf: Base,
	MarkdownRenderer: { render: async () => {} },
	debounce: (fn) => fn,
	setIcon: () => {},
	getAllTags: (cache) => {
		const tags = cache?.frontmatter?.tags;
		return (Array.isArray(tags) ? tags : tags ? [tags] : []).map((t) => (String(t).startsWith("#") ? String(t) : `#${t}`));
	},
	FuzzySuggestModal: Base,
	MarkdownView: Base,
	Modal: Base,
	Notice: class {
		constructor(msg) {
			stub.notices.push(msg);
		}
		hide() {}
		setMessage() {}
	},
	Platform: { isMobile: false, isMobileApp: false, isDesktop: true, isDesktopApp: true },
	Plugin: Base,
	PluginSettingTab: Base,
	Setting: Base,
	TFile: class {},
	TFolder: class {},
	htmlToMarkdown: (html) =>
		String(html)
			.replace(/<\/p>\s*/g, "\n\n")
			.replace(/<br\s*\/?>/g, "\n")
			.replace(/<\/?(strong|b)>/g, "**")
			.replace(/<\/?(em|i)>/g, "*")
			.replace(/<h1[^>]*>/g, "# ")
			.replace(/<h2[^>]*>/g, "## ")
			.replace(/<\/h\d>/g, "\n\n")
			.replace(/<li>/g, "- ")
			.replace(/<\/li>/g, "\n")
			.replace(/<[^>]+>/g, "")
			.replace(/&amp;/g, "&")
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
	moment,
	normalizePath: (p) => String(p).replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, ""),
	requestUrl: async (req) => {
		if (!stub.fetch) throw new Error("requestUrl is not stubbed");
		return stub.fetch(req);
	},
	notices: [],
	fetch: null,
};

const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
	if (request === "obsidian") return "obsidian-stub";
	return resolve.call(this, request, ...rest);
};
require.cache["obsidian-stub"] = { id: "obsidian-stub", filename: "obsidian-stub", loaded: true, exports: stub };

globalThis.window = globalThis;
module.exports = stub;
