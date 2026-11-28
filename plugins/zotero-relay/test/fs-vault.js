// A small Obsidian App stand-in backed by a real folder on disk, for live end-to-end checks.
"use strict";
const fs = require("fs");
const path = require("path");
const stub = require("./obsidian-stub");

function makeFile(rel) {
	const f = new stub.TFile();
	f.path = rel;
	f.name = path.posix.basename(rel);
	f.extension = f.name.includes(".") ? f.name.split(".").pop() : "";
	f.basename = f.name.replace(/\.[^.]+$/, "");
	return f;
}

function walk(root, dir = "", out = []) {
	for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
		if (e.name.startsWith(".")) continue;
		const rel = dir ? `${dir}/${e.name}` : e.name;
		if (e.isDirectory()) walk(root, rel, out);
		else out.push(rel);
	}
	return out;
}

function parseCache(text) {
	let frontmatter;
	let bodyStart = 0;
	const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
	if (m) {
		bodyStart = m[0].length;
		frontmatter = {};
		for (const line of m[1].split("\n")) {
			const kv = /^([^\s:#][^:]*):\s*(.*)$/.exec(line);
			if (!kv) continue;
			try {
				frontmatter[kv[1]] = JSON.parse(kv[2]);
			} catch {
				frontmatter[kv[1]] = kv[2];
			}
		}
	}
	const headings = [];
	let offset = bodyStart;
	let fenced = false;
	for (const line of text.slice(bodyStart).split("\n")) {
		if (/^```/.test(line)) fenced = !fenced;
		const h = !fenced && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
		if (h) headings.push({ heading: h[2], level: h[1].length, position: { start: { offset }, end: { offset: offset + line.length } } });
		offset += line.length + 1;
	}
	return { frontmatter, headings };
}

function makeFsApp(root) {
	const abs = (rel) => path.join(root, rel);
	const app = {
		vault: {
			configDir: ".obsidian",
			getMarkdownFiles: () => walk(root).filter((p) => p.endsWith(".md")).map(makeFile),
			getFiles: () => walk(root).map(makeFile),
			getAbstractFileByPath: (rel) => {
				if (!rel || !fs.existsSync(abs(rel))) return null;
				return fs.statSync(abs(rel)).isDirectory() ? { path: rel } : makeFile(rel);
			},
			read: async (f) => fs.readFileSync(abs(f.path), "utf8"),
			cachedRead: async (f) => fs.readFileSync(abs(f.path), "utf8"),
			create: async (rel, content) => {
				if (fs.existsSync(abs(rel))) throw new Error(`File already exists: ${rel}`);
				fs.writeFileSync(abs(rel), content);
				return makeFile(rel);
			},
			createFolder: async (rel) => fs.mkdirSync(abs(rel), { recursive: true }),
			process: async (f, fn) => {
				const next = fn(fs.readFileSync(abs(f.path), "utf8"));
				fs.writeFileSync(abs(f.path), next);
				return next;
			},
			adapter: {
				exists: async (rel) => fs.existsSync(abs(rel)),
				mkdir: async (rel) => fs.mkdirSync(abs(rel), { recursive: true }),
				write: async (rel, c) => fs.writeFileSync(abs(rel), c),
				read: async (rel) => fs.readFileSync(abs(rel), "utf8"),
				list: async (rel) => {
					const entries = fs.readdirSync(abs(rel), { withFileTypes: true });
					return { files: entries.filter((e) => e.isFile()).map((e) => `${rel}/${e.name}`), folders: entries.filter((e) => e.isDirectory()).map((e) => `${rel}/${e.name}`) };
				},
				remove: async (rel) => fs.rmSync(abs(rel)),
			},
		},
		metadataCache: {
			getFileCache: (f) => (fs.existsSync(abs(f.path)) ? parseCache(fs.readFileSync(abs(f.path), "utf8")) : null),
			getFirstLinkpathDest: () => null,
		},
		fileManager: { processFrontMatter: async () => {}, generateMarkdownLink: (f) => `[[${f.basename}]]` },
		workspace: { getActiveFile: () => null, getLeaf: () => ({ openFile: async () => {} }) },
	};
	return app;
}

module.exports = { makeFsApp, makeFile };
