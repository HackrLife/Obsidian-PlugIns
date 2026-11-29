import {
	App,
	Editor,
	FuzzySuggestModal,
	Modal,
	Notice,
	Platform,
	Plugin,
	PluginSettingTab,
	Setting,
	SettingDefinitionItem,
	TFile,
	htmlToMarkdown,
	moment as obsidianMoment,
	normalizePath,
	requestUrl,
} from "obsidian";

/* ================================================================== */
/* Template engine: a Nunjucks-compatible interpreter                  */
/* ================================================================== */
/*
 * Templates are parsed into a tree and interpreted. Nothing is compiled
 * to JavaScript, so there is no eval and no new Function. The supported
 * subset is the published compatibility contract in the README; anything
 * outside it stops with the template path, the construct and the line.
 */

import type MomentFactory from "moment";

/** Obsidian's bundled moment, typed as the callable it is at runtime. */
const moment = obsidianMoment as unknown as typeof MomentFactory;
type Moment = MomentFactory.Moment;

export class TemplateError extends Error {
	line: number;
	path: string;
	construct: string;
	constructor(message: string, line: number, construct = "", path = "") {
		super(message);
		this.line = line;
		this.construct = construct;
		this.path = path;
	}
	describe(): string {
		const where = this.path ? `${this.path}, line ${this.line}` : `line ${this.line}`;
		return `${where}: ${this.message}`;
	}
}

/* ---------- Lexer: split the template into text and tags ---------- */

type RawToken =
	| { kind: "text"; value: string; line: number }
	| { kind: "var" | "block"; value: string; line: number; trimLeft: boolean; trimRight: boolean }
	| { kind: "comment"; line: number; trimLeft: boolean; trimRight: boolean };

export interface EngineOptions {
	trimBlocks?: boolean;
	lstripBlocks?: boolean;
}

function countLines(text: string): number {
	let n = 0;
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
	return n;
}

/** Finds the end of a tag, skipping over quoted strings inside it. */
function findTagEnd(src: string, from: number, close: string): number {
	let quote = "";
	for (let i = from; i < src.length; i++) {
		const ch = src[i];
		if (quote) {
			if (ch === "\\") i++;
			else if (ch === quote) quote = "";
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (src.startsWith(close, i)) return i;
	}
	return -1;
}

function lex(src: string, opts: EngineOptions): RawToken[] {
	const tokens: RawToken[] = [];
	let pos = 0;
	let line = 1;
	const pushText = (value: string) => {
		if (value) tokens.push({ kind: "text", value, line });
		line += countLines(value);
	};
	while (pos < src.length) {
		const next = src.slice(pos).search(/\{[{%#]/);
		if (next < 0) {
			pushText(src.slice(pos));
			break;
		}
		pushText(src.slice(pos, pos + next));
		pos += next;
		const open = src.slice(pos, pos + 2);
		const startLine = line;
		if (open === "{#") {
			const end = src.indexOf("#}", pos + 2);
			if (end < 0) throw new TemplateError("A comment is never closed with #}", startLine, "{#");
			const body = src.slice(pos + 2, end);
			tokens.push({ kind: "comment", line: startLine, trimLeft: body.startsWith("-"), trimRight: body.endsWith("-") });
			line += countLines(body);
			pos = end + 2;
			continue;
		}
		const close = open === "{{" ? "}}" : "%}";
		const end = findTagEnd(src, pos + 2, close);
		if (end < 0) throw new TemplateError(`A tag is never closed with ${close}`, startLine, open);
		let body = src.slice(pos + 2, end);
		const trimLeft = body.startsWith("-");
		const trimRight = body.endsWith("-") && body.length > (trimLeft ? 1 : 0);
		if (trimLeft) body = body.slice(1);
		if (trimRight) body = body.slice(0, -1);
		line += countLines(src.slice(pos, end + 2));
		pos = end + 2;
		if (open === "{{") {
			tokens.push({ kind: "var", value: body, line: startLine, trimLeft, trimRight });
			continue;
		}
		const tagName = body.trim().split(/\s+/)[0] ?? "";
		tokens.push({ kind: "block", value: body, line: startLine, trimLeft, trimRight });
		if (tagName === "raw" || tagName === "verbatim") {
			const endRe = new RegExp(`\\{%(-?)\\s*end${tagName}\\s*(-?)%\\}`, "g");
			endRe.lastIndex = pos;
			const m = endRe.exec(src);
			if (!m) throw new TemplateError(`{% ${tagName} %} is never closed`, startLine, tagName);
			pushText(src.slice(pos, m.index));
			tokens.push({ kind: "block", value: ` end${tagName} `, line, trimLeft: m[1] === "-", trimRight: m[2] === "-" });
			line += countLines(m[0]);
			pos = m.index + m[0].length;
		}
	}
	// Whitespace control, applied the way Nunjucks applies it.
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (!t || t.kind !== "text") continue;
		const prev = tokens[i - 1];
		const next = tokens[i + 1];
		if (prev && prev.kind !== "text" && prev.trimRight) t.value = t.value.replace(/^\s*/, "");
		else if (opts.trimBlocks && prev && prev.kind === "block") t.value = t.value.replace(/^\r?\n/, "");
		if (next && next.kind !== "text" && next.trimLeft) t.value = t.value.replace(/\s*$/, "");
		else if (opts.lstripBlocks && next && next.kind === "block") t.value = t.value.replace(/(^|\n)[ \t]*$/, "$1");
	}
	return tokens;
}

/* ---------- Expression tokenizer ---------- */

type ExprToken = { t: "num"; v: number } | { t: "str"; v: string } | { t: "name"; v: string } | { t: "op"; v: string } | { t: "regex"; v: string; flags: string };

const OPERATORS = ["===", "!==", "**", "//", "==", "!=", "<=", ">=", "<", ">", "+", "-", "*", "/", "%", "~", "|", ".", ",", ":", "(", ")", "[", "]", "{", "}", "="];

function tokenizeExpr(src: string, line: number): ExprToken[] {
	const out: ExprToken[] = [];
	let i = 0;
	while (i < src.length) {
		const ch = src.charAt(i);
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			let s = "";
			i++;
			while (i < src.length && src[i] !== ch) {
				if (src[i] === "\\" && i + 1 < src.length) {
					i++;
					const e = src.charAt(i);
					s += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e;
				} else s += src[i];
				i++;
			}
			if (i >= src.length) throw new TemplateError("A string is never closed", line, ch);
			i++;
			out.push({ t: "str", v: s });
			continue;
		}
		if (ch === "r" && src[i + 1] === "/") {
			let j = i + 2;
			let body = "";
			while (j < src.length && src[j] !== "/") {
				if (src[j] === "\\") {
					body += src.slice(j, j + 2);
					j += 2;
				} else body += src[j++];
			}
			if (j >= src.length) throw new TemplateError("A regular expression is never closed", line, "r/");
			j++;
			const flagMatch = /^[gimyus]*/.exec(src.slice(j));
			const flags = flagMatch ? flagMatch[0] : "";
			out.push({ t: "regex", v: body, flags });
			i = j + flags.length;
			continue;
		}
		const num = /^\d+(\.\d+)?/.exec(src.slice(i));
		if (num) {
			out.push({ t: "num", v: parseFloat(num[0]) });
			i += num[0].length;
			continue;
		}
		const name = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
		if (name) {
			out.push({ t: "name", v: name[0] });
			i += name[0].length;
			continue;
		}
		const op = OPERATORS.find((o) => src.startsWith(o, i));
		if (!op) throw new TemplateError(`Unexpected character "${ch}"`, line, ch);
		out.push({ t: "op", v: op });
		i += op.length;
	}
	return out;
}

/* ---------- Expression tree ---------- */

type Expr =
	| { k: "lit"; v: unknown }
	| { k: "regex"; src: string; flags: string }
	| { k: "name"; n: string }
	| { k: "get"; obj: Expr; key: Expr }
	| { k: "call"; fn: Expr; args: Expr[]; kwargs: Record<string, Expr>; label: string }
	| { k: "filter"; name: string; input: Expr; args: Expr[]; kwargs: Record<string, Expr> }
	| { k: "unary"; op: string; x: Expr }
	| { k: "bin"; op: string; a: Expr; b: Expr }
	| { k: "compare"; first: Expr; rest: { op: string; x: Expr }[] }
	| { k: "and" | "or"; a: Expr; b: Expr }
	| { k: "not"; x: Expr }
	| { k: "in"; a: Expr; b: Expr }
	| { k: "is"; x: Expr; test: string; args: Expr[] }
	| { k: "cond"; cond: Expr; a: Expr; b: Expr | null }
	| { k: "array"; items: Expr[] }
	| { k: "dict"; pairs: [Expr, Expr][] };

class ExprParser {
	private pos = 0;
	constructor(
		private tokens: ExprToken[],
		private line: number,
		private knownFilter: (name: string) => boolean,
	) {}

	private peek(offset = 0): ExprToken | undefined {
		return this.tokens[this.pos + offset];
	}
	private isOp(v: string, offset = 0): boolean {
		const t = this.peek(offset);
		return !!t && t.t === "op" && t.v === v;
	}
	private isName(v: string, offset = 0): boolean {
		const t = this.peek(offset);
		return !!t && t.t === "name" && t.v === v;
	}
	private skipOp(v: string): boolean {
		if (this.isOp(v)) {
			this.pos++;
			return true;
		}
		return false;
	}
	private skipName(v: string): boolean {
		if (this.isName(v)) {
			this.pos++;
			return true;
		}
		return false;
	}
	private expectOp(v: string): void {
		if (!this.skipOp(v)) throw this.fail(`Expected "${v}"`);
	}
	fail(message: string): TemplateError {
		const t = this.peek();
		const near = t ? ` near "${"v" in t ? String(t.v) : ""}"` : " at the end of the tag";
		return new TemplateError(message + near, this.line, "expression");
	}
	atEnd(): boolean {
		return this.pos >= this.tokens.length;
	}
	expectEnd(): void {
		if (!this.atEnd()) throw this.fail("Unexpected token");
	}
	takeName(): string {
		const t = this.peek();
		if (!t || t.t !== "name") throw this.fail("Expected a name");
		this.pos++;
		return t.v;
	}
	parseExpression(): Expr {
		const node = this.parseOr();
		if (this.skipName("if")) {
			const cond = this.parseOr();
			const b = this.skipName("else") ? this.parseOr() : null;
			return { k: "cond", cond, a: node, b };
		}
		return node;
	}
	private parseOr(): Expr {
		let node = this.parseAnd();
		while (this.skipName("or")) node = { k: "or", a: node, b: this.parseAnd() };
		return node;
	}
	private parseAnd(): Expr {
		let node = this.parseNot();
		while (this.skipName("and")) node = { k: "and", a: node, b: this.parseNot() };
		return node;
	}
	private parseNot(): Expr {
		if (this.skipName("not")) return { k: "not", x: this.parseNot() };
		return this.parseIn();
	}
	private parseIn(): Expr {
		let node = this.parseIs();
		for (;;) {
			if (this.isName("not") && this.isName("in", 1)) {
				this.pos += 2;
				node = { k: "not", x: { k: "in", a: node, b: this.parseIs() } };
			} else if (this.skipName("in")) {
				node = { k: "in", a: node, b: this.parseIs() };
			} else return node;
		}
	}
	private parseIs(): Expr {
		const node = this.parseCompare();
		if (!this.skipName("is")) return node;
		const negate = this.skipName("not");
		const t = this.peek();
		let test: string;
		if (t && t.t === "name") test = this.takeName();
		else if (t && t.t === "op" && ["==", "!=", "<", ">", "<=", ">="].includes(t.v)) {
			this.pos++;
			test = t.v;
		} else throw this.fail("Expected a test name after is");
		let args: Expr[] = [];
		if (this.isOp("(")) args = this.parseArgs().args;
		else if (!this.atEnd() && !this.isOp(")") && !this.isOp(",") && !this.isOp("%") && this.peek()?.t !== "name") {
			args = [this.parseCompare()];
		}
		const isNode: Expr = { k: "is", x: node, test, args };
		return negate ? { k: "not", x: isNode } : isNode;
	}
	private parseCompare(): Expr {
		const first = this.parseConcat();
		const rest: { op: string; x: Expr }[] = [];
		for (;;) {
			const t = this.peek();
			if (t && t.t === "op" && ["==", "===", "!=", "!==", "<", ">", "<=", ">="].includes(t.v)) {
				this.pos++;
				rest.push({ op: t.v, x: this.parseConcat() });
			} else break;
		}
		return rest.length ? { k: "compare", first, rest } : first;
	}
	private parseConcat(): Expr {
		let node = this.parseAdd();
		while (this.skipOp("~")) node = { k: "bin", op: "~", a: node, b: this.parseAdd() };
		return node;
	}
	// Nunjucks gives each arithmetic operator its own precedence level; this mirrors it.
	private parseAdd(): Expr {
		let node = this.parseSub();
		while (this.skipOp("+")) node = { k: "bin", op: "+", a: node, b: this.parseSub() };
		return node;
	}
	private parseSub(): Expr {
		let node = this.parseMul();
		while (this.skipOp("-")) node = { k: "bin", op: "-", a: node, b: this.parseMul() };
		return node;
	}
	private parseMul(): Expr {
		let node = this.parseDiv();
		while (this.skipOp("*")) node = { k: "bin", op: "*", a: node, b: this.parseDiv() };
		return node;
	}
	private parseDiv(): Expr {
		let node = this.parseFloorDiv();
		while (this.skipOp("/")) node = { k: "bin", op: "/", a: node, b: this.parseFloorDiv() };
		return node;
	}
	private parseFloorDiv(): Expr {
		let node = this.parseMod();
		while (this.skipOp("//")) node = { k: "bin", op: "//", a: node, b: this.parseMod() };
		return node;
	}
	private parseMod(): Expr {
		let node = this.parsePow();
		while (this.skipOp("%")) node = { k: "bin", op: "%", a: node, b: this.parsePow() };
		return node;
	}
	private parsePow(): Expr {
		let node = this.parseUnary();
		while (this.skipOp("**")) node = { k: "bin", op: "**", a: node, b: this.parseUnary() };
		return node;
	}
	private parseUnary(noFilters = false): Expr {
		let node: Expr;
		if (this.skipOp("-")) node = { k: "unary", op: "-", x: this.parseUnary(true) };
		else if (this.skipOp("+")) node = { k: "unary", op: "+", x: this.parseUnary(true) };
		else node = this.parsePrimary();
		if (!noFilters) node = this.parseFilters(node);
		return node;
	}
	parseFilters(node: Expr): Expr {
		while (this.skipOp("|")) {
			let name = this.takeName();
			while (this.isOp(".")) {
				this.pos++;
				name += "." + this.takeName();
			}
			if (!this.knownFilter(name)) throw new TemplateError(`Unknown filter "${name}"`, this.line, `filter ${name}`);
			let args: Expr[] = [];
			let kwargs: Record<string, Expr> = {};
			if (this.isOp("(")) ({ args, kwargs } = this.parseArgs());
			node = { k: "filter", name, input: node, args, kwargs };
		}
		return node;
	}
	parseArgs(): { args: Expr[]; kwargs: Record<string, Expr> } {
		this.expectOp("(");
		const args: Expr[] = [];
		const kwargs: Record<string, Expr> = {};
		while (!this.isOp(")")) {
			if (args.length || Object.keys(kwargs).length) this.expectOp(",");
			if (this.isOp(")")) break;
			const t = this.peek();
			if (t && t.t === "name" && this.isOp("=", 1)) {
				this.pos += 2;
				kwargs[t.v] = this.parseExpression();
			} else args.push(this.parseExpression());
		}
		this.expectOp(")");
		return { args, kwargs };
	}
	private parsePrimary(): Expr {
		const t = this.peek();
		if (!t) throw this.fail("Expected a value");
		let node: Expr;
		if (t.t === "str") {
			this.pos++;
			node = { k: "lit", v: t.v };
		} else if (t.t === "num") {
			this.pos++;
			node = { k: "lit", v: t.v };
		} else if (t.t === "regex") {
			this.pos++;
			node = { k: "regex", src: t.v, flags: t.flags };
		} else if (t.t === "name") {
			this.pos++;
			if (t.v === "true" || t.v === "True") node = { k: "lit", v: true };
			else if (t.v === "false" || t.v === "False") node = { k: "lit", v: false };
			else if (t.v === "none" || t.v === "None" || t.v === "null") node = { k: "lit", v: null };
			else node = { k: "name", n: t.v };
		} else if (t.v === "(") {
			this.pos++;
			const first = this.parseExpression();
			if (this.isOp(",")) {
				const items = [first];
				while (this.skipOp(",")) if (!this.isOp(")")) items.push(this.parseExpression());
				node = { k: "array", items };
			} else node = first;
			this.expectOp(")");
		} else if (t.v === "[") {
			this.pos++;
			const items: Expr[] = [];
			while (!this.isOp("]")) {
				if (items.length) this.expectOp(",");
				if (this.isOp("]")) break;
				items.push(this.parseExpression());
			}
			this.expectOp("]");
			node = { k: "array", items };
		} else if (t.v === "{") {
			this.pos++;
			const pairs: [Expr, Expr][] = [];
			while (!this.isOp("}")) {
				if (pairs.length) this.expectOp(",");
				if (this.isOp("}")) break;
				const keyTok = this.peek();
				let key: Expr;
				if (keyTok && keyTok.t === "name") {
					this.pos++;
					key = { k: "lit", v: keyTok.v };
				} else key = this.parsePrimary();
				this.expectOp(":");
				pairs.push([key, this.parseExpression()]);
			}
			this.expectOp("}");
			node = { k: "dict", pairs };
		} else throw this.fail("Expected a value");
		return this.parsePostfix(node);
	}
	private parsePostfix(node: Expr): Expr {
		for (;;) {
			if (this.isOp("(")) {
				const { args, kwargs } = this.parseArgs();
				node = { k: "call", fn: node, args, kwargs, label: exprLabel(node) };
			} else if (this.skipOp("[")) {
				node = { k: "get", obj: node, key: this.parseExpression() };
				this.expectOp("]");
			} else if (this.skipOp(".")) {
				const t = this.peek();
				if (t && (t.t === "name" || t.t === "num")) {
					this.pos++;
					node = { k: "get", obj: node, key: { k: "lit", v: t.v } };
				} else throw this.fail("Expected a property name");
			} else return node;
		}
	}
}

function exprLabel(e: Expr): string {
	if (e.k === "name") return e.n;
	if (e.k === "get" && e.key.k === "lit") return `${exprLabel(e.obj)}.${String(e.key.v)}`;
	return "expression";
}

/* ---------- Statement tree ---------- */

type Node =
	| { k: "text"; v: string }
	| { k: "out"; e: Expr; line: number }
	| { k: "if"; branches: { cond: Expr; body: Node[] }[]; else_: Node[] | null; line: number }
	| { k: "for"; names: string[]; iter: Expr; body: Node[]; else_: Node[] | null; line: number }
	| { k: "set"; names: string[]; value: Expr | null; body: Node[] | null; line: number }
	| { k: "include"; e: Expr; ignoreMissing: boolean; line: number }
	| { k: "persist"; id: Expr; body: Node[]; line: number };

const UNSUPPORTED_TAGS: Record<string, string> = {
	macro: "Write the markup out where it is used, or move it into a separate template and include it.",
	call: "Write the markup out where it is used, or move it into a separate template and include it.",
	extends: "Copy the parent template's content into this one, or include shared parts.",
	block: "Copy the parent template's content into this one, or include shared parts.",
	import: "Use include for shared markup.",
	from: "Use include for shared markup.",
	filter: "Apply the filter to a value with {{ value | filter }} instead of a filter block.",
	asyncEach: "Use a plain for loop.",
	asyncAll: "Use a plain for loop.",
	ifAsync: "Use a plain if.",
};

const END_TAGS = new Set(["endif", "elif", "elseif", "else", "endfor", "endset", "endraw", "endverbatim", "endpersist"]);

class TemplateParser {
	private pos = 0;
	constructor(
		private tokens: RawToken[],
		private knownFilter: (name: string) => boolean,
	) {}

	parse(): Node[] {
		const body = this.parseUntil([]);
		const t = this.tokens[this.pos];
		if (t && t.kind === "block") {
			const name = t.value.trim().split(/\s+/)[0] ?? "";
			throw new TemplateError(`{% ${name} %} has no matching opening tag`, t.line, name);
		}
		return body;
	}

	private expr(src: string, line: number): ExprParser {
		return new ExprParser(tokenizeExpr(src, line), line, this.knownFilter);
	}

	/** Parses nodes until one of the given closing tags; leaves the closing tag unconsumed. */
	private parseUntil(stop: string[]): Node[] {
		const out: Node[] = [];
		while (this.pos < this.tokens.length) {
			const t = this.tokens[this.pos];
			if (!t) break;
			if (t.kind === "text") {
				out.push({ k: "text", v: t.value });
				this.pos++;
			} else if (t.kind === "comment") {
				this.pos++;
			} else if (t.kind === "var") {
				const p = this.expr(t.value, t.line);
				const e = p.parseExpression();
				p.expectEnd();
				out.push({ k: "out", e, line: t.line });
				this.pos++;
			} else {
				const name = t.value.trim().split(/\s+/)[0] ?? "";
				if (stop.includes(name)) return out;
				if (END_TAGS.has(name)) {
					if (stop.length) throw new TemplateError(`Found {% ${name} %} where {% ${stop[stop.length - 1] ?? ""} %} was expected`, t.line, name);
					throw new TemplateError(`{% ${name} %} has no matching opening tag`, t.line, name);
				}
				out.push(this.parseTag(name, t.value.trim().slice(name.length), t.line));
			}
		}
		const closer = stop[stop.length - 1];
		if (closer) throw new TemplateError(`Expected {% ${closer} %} before the end of the template`, this.lastLine(), closer);
		return out;
	}

	private lastLine(): number {
		const t = this.tokens[this.tokens.length - 1];
		if (!t) return 1;
		return t.kind === "text" ? t.line + countLines(t.value) : t.line;
	}

	private closingTag(): { name: string; rest: string; line: number } {
		const t = this.tokens[this.pos];
		if (!t || t.kind !== "block") throw new TemplateError("Unexpected end of template", this.lastLine(), "");
		this.pos++;
		const value = t.value.trim();
		const name = value.split(/\s+/)[0] ?? "";
		return { name, rest: value.slice(name.length), line: t.line };
	}

	private parseTag(name: string, rest: string, line: number): Node {
		this.pos++;
		if (name in UNSUPPORTED_TAGS) {
			throw new TemplateError(`{% ${name} %} is not supported. ${UNSUPPORTED_TAGS[name] ?? ""}`, line, name);
		}
		switch (name) {
			case "if": {
				const branches: { cond: Expr; body: Node[] }[] = [];
				let cond = this.fullExpr(rest, line);
				let else_: Node[] | null = null;
				for (;;) {
					const body = this.parseUntil(["elif", "elseif", "else", "endif"]);
					branches.push({ cond, body });
					const close = this.closingTag();
					if (close.name === "endif") break;
					if (close.name === "else") {
						else_ = this.parseUntil(["endif"]);
						this.closingTag();
						break;
					}
					cond = this.fullExpr(close.rest, close.line);
				}
				return { k: "if", branches, else_, line };
			}
			case "for": {
				const { names, iterSrc } = this.forNames(rest, line);
				const iterParser = this.expr(iterSrc, line);
				const iter = iterParser.parseExpression();
				iterParser.expectEnd();
				const body = this.parseUntil(["else", "endfor"]);
				let else_: Node[] | null = null;
				const close = this.closingTag();
				if (close.name === "else") {
					else_ = this.parseUntil(["endfor"]);
					this.closingTag();
				}
				return { k: "for", names, iter, body, else_, line };
			}
			case "set": {
				const eq = findTopLevelEquals(rest);
				const namesSrc = eq < 0 ? rest : rest.slice(0, eq);
				const names = namesSrc.split(",").map((s) => s.trim());
				if (!names.every((n) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n))) {
					throw new TemplateError("{% set %} needs one or more variable names", line, "set");
				}
				if (eq >= 0) return { k: "set", names, value: this.fullExpr(rest.slice(eq + 1), line), body: null, line };
				const body = this.parseUntil(["endset"]);
				this.closingTag();
				return { k: "set", names, value: null, body, line };
			}
			case "raw":
			case "verbatim": {
				const body = this.parseUntil([`end${name}`]);
				this.closingTag();
				return { k: "if", branches: [{ cond: { k: "lit", v: true }, body }], else_: null, line };
			}
			case "include": {
				let src = rest;
				let ignoreMissing = false;
				const m = /\s+ignore\s+missing\s*$/.exec(src);
				if (m) {
					ignoreMissing = true;
					src = src.slice(0, m.index);
				}
				return { k: "include", e: this.fullExpr(src, line), ignoreMissing, line };
			}
			case "persist": {
				const id = this.fullExpr(rest, line);
				const body = this.parseUntil(["endpersist"]);
				this.closingTag();
				return { k: "persist", id, body, line };
			}
			default:
				throw new TemplateError(`Unknown tag {% ${name} %}`, line, name);
		}
	}

	private forNames(rest: string, line: number): { names: string[]; iterSrc: string } {
		const m = /^\s*([A-Za-z_$][A-Za-z0-9_$]*(?:\s*,\s*[A-Za-z_$][A-Za-z0-9_$]*)*)\s+in\s+([\s\S]+)$/.exec(rest);
		if (!m || !m[1] || !m[2]) throw new TemplateError("{% for %} should look like {% for item in items %}", line, "for");
		return { names: m[1].split(",").map((s) => s.trim()), iterSrc: m[2] };
	}

	private fullExpr(src: string, line: number): Expr {
		const p = this.expr(src, line);
		const e = p.parseExpression();
		p.expectEnd();
		return e;
	}
}

function findTopLevelEquals(src: string): number {
	let quote = "";
	let depth = 0;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (quote) {
			if (ch === "\\") i++;
			else if (ch === quote) quote = "";
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === "(" || ch === "[" || ch === "{") depth++;
		else if (ch === ")" || ch === "]" || ch === "}") depth--;
		else if (ch === "=" && depth === 0 && src[i + 1] !== "=" && src[i - 1] !== "=" && src[i - 1] !== "!" && src[i - 1] !== "<" && src[i - 1] !== ">") return i;
	}
	return -1;
}

/* ---------- Runtime ---------- */

const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function checkKey(key: unknown, line: number): void {
	if (typeof key === "string" && (BLOCKED_KEYS.has(key) || key.startsWith("__"))) {
		throw new TemplateError(`Access to "${key}" is blocked`, line, key);
	}
}

class Frame {
	vars = new Map<string, unknown>();
	constructor(
		public parent: Frame | null = null,
		public isolateWrites = false,
	) {}
	lookup(name: string): unknown {
		if (this.vars.has(name)) {
			const v = this.vars.get(name);
			if (v !== undefined) return v;
		}
		return this.parent ? this.parent.lookup(name) : undefined;
	}
	resolve(name: string, forWrite: boolean): Frame | null {
		if (this.vars.get(name) !== undefined) return this;
		const p = forWrite && this.isolateWrites ? null : this.parent;
		return p ? p.resolve(name, false) : null;
	}
	set(name: string, value: unknown, resolveUp = false): void {
		if (resolveUp) {
			const owner = this.resolve(name, true);
			if (owner) {
				owner.vars.set(name, value);
				return;
			}
		}
		this.vars.set(name, value);
	}
	push(isolateWrites = false): Frame {
		return new Frame(this, isolateWrites);
	}
}

function isMoment(v: unknown): v is Moment {
	return moment.isMoment(v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v) && !isMoment(v) && !(v instanceof RegExp) && !(v instanceof Date);
}

function output(v: unknown): string {
	return v === undefined || v === null ? "" : String(v);
}

function hasOwn(obj: unknown, key: string): boolean {
	return typeof obj === "object" && obj !== null && Object.prototype.hasOwnProperty.call(obj, key);
}

/** Follows a dotted attribute path using own properties only, as Nunjucks does. */
function attrGetter(attr: unknown): (item: unknown) => unknown {
	const parts = attr === undefined || attr === null || attr === "" ? [] : typeof attr === "string" ? attr.split(".") : [String(attr)];
	return (item: unknown) => {
		let cur: unknown = item;
		for (const part of parts) {
			if (BLOCKED_KEYS.has(part)) return undefined;
			if (typeof cur === "string" && /^\d+$/.test(part)) cur = cur[Number(part)];
			else if (hasOwn(cur, part)) cur = (cur as Record<string, unknown>)[part];
			else return undefined;
		}
		return cur;
	};
}

function normalize<T>(value: unknown, def: T): unknown {
	return value === null || value === undefined || value === false ? def : value;
}

function toStr(value: unknown): string {
	return String(normalize(value, ""));
}

function escapeHtml(s: string): string {
	return s.replace(/[&"'<>\\]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "'": "&#39;", "<": "&lt;", ">": "&gt;", "\\": "&#92;" })[c] ?? c);
}

function asArray(v: unknown): unknown[] {
	if (Array.isArray(v)) return v;
	if (typeof v === "string") return v.split("");
	if (v === null || v === undefined) return [];
	if (typeof v === "object" && Symbol.iterator in v) return Array.from(v as Iterable<unknown>);
	return [];
}

/** Date formats people type into Zotero's Date field, tried after ISO 8601. */
const LOOSE_DATE_FORMATS = ["MMMM D, YYYY", "MMM D, YYYY", "D MMMM YYYY", "D MMM YYYY", "MMMM YYYY", "MMM YYYY", "M/D/YYYY", "M/YYYY", "D.M.YYYY", "YYYY/M/D", "YYYY"];

function toMoment(v: unknown): Moment | null {
	if (v === null || v === undefined || v === "") return null;
	if (isMoment(v)) return v;
	if (typeof v === "string") {
		const text = v.trim();
		const iso = moment(text, moment.ISO_8601, true);
		if (iso.isValid()) return iso;
		const loose = moment(text, LOOSE_DATE_FORMATS, "en", true);
		return loose.isValid() ? loose : null;
	}
	if (v instanceof Date || typeof v === "number") {
		const m = moment(v);
		return m.isValid() ? m : null;
	}
	return null;
}

type FilterFn = (this: Interpreter, input: unknown, args: unknown[], kwargs: Record<string, unknown>, line: number) => unknown;

const TESTS: Record<string, (v: unknown, arg: unknown) => boolean> = {
	defined: (v) => v !== undefined,
	undefined: (v) => v === undefined,
	none: (v) => v === null,
	null: (v) => v === null,
	string: (v) => typeof v === "string",
	number: (v) => typeof v === "number",
	odd: (v) => Number(v) % 2 === 1,
	even: (v) => Number(v) % 2 === 0,
	divisibleby: (v, a) => Number(v) % Number(a) === 0,
	truthy: (v) => !!v,
	falsy: (v) => !v,
	callable: (v) => typeof v === "function",
	iterable: (v) => Array.isArray(v) || typeof v === "string",
	mapping: (v) => isPlainObject(v),
	lower: (v) => typeof v === "string" && v.toLowerCase() === v,
	upper: (v) => typeof v === "string" && v.toUpperCase() === v,
	equalto: (v, a) => v === a,
	eq: (v, a) => v === a,
	sameas: (v, a) => v === a,
	ne: (v, a) => v !== a,
	"==": (v, a) => v === a,
	"!=": (v, a) => v !== a,
	gt: (v, a) => (v as number) > (a as number),
	greaterthan: (v, a) => (v as number) > (a as number),
	ge: (v, a) => (v as number) >= (a as number),
	lt: (v, a) => (v as number) < (a as number),
	lessthan: (v, a) => (v as number) < (a as number),
	le: (v, a) => (v as number) <= (a as number),
	">": (v, a) => (v as number) > (a as number),
	">=": (v, a) => (v as number) >= (a as number),
	"<": (v, a) => (v as number) < (a as number),
	"<=": (v, a) => (v as number) <= (a as number),
};

const FILTERBY_OPS = ["contains", "startswith", "endswith", "dateafter", "dateonorafter", "datebefore", "dateonorbefore"];

export const FILTERS: Record<string, FilterFn> = {
	// Zotero Integration's own filters
	filterby(input, [prop, op, value], _kw, line) {
		const operator = String(op ?? "").toLowerCase();
		if (!FILTERBY_OPS.includes(operator)) {
			throw new TemplateError(`filterby does not know the operator "${String(op)}". Use one of ${FILTERBY_OPS.join(", ")}`, line, "filter filterby");
		}
		const get = attrGetter(prop);
		return asArray(input).filter((item) => {
			const field = get(item);
			if (operator.startsWith("date")) {
				const a = toMoment(field);
				const b = toMoment(value);
				if (!a || !b) return false;
				if (operator === "dateafter") return a.isAfter(b);
				if (operator === "dateonorafter") return a.isSameOrAfter(b);
				if (operator === "datebefore") return a.isBefore(b);
				return a.isSameOrBefore(b);
			}
			if (field === undefined || field === null) return false;
			const s = String(field);
			const v = String(value ?? "");
			if (operator === "contains") return Array.isArray(field) ? field.includes(value) : s.includes(v);
			if (operator === "startswith") return s.startsWith(v);
			return s.endsWith(v);
		});
	},
	format(input, [fmt]) {
		const m = toMoment(input);
		if (!m) return "";
		return typeof fmt === "string" ? m.format(fmt) : m.format();
	},
	setAttribute(input, [key, value], _kw, line) {
		checkKey(key, line);
		if (isPlainObject(input)) input[String(key)] = value;
		return input;
	},
	// Nunjucks built-ins
	abs: (v) => Math.abs(v as number),
	batch(input, [size, fill]) {
		const arr = asArray(input);
		const n = Number(size);
		const res: unknown[][] = [];
		let tmp: unknown[] = [];
		for (let i = 0; i < arr.length; i++) {
			if (i % n === 0 && tmp.length) {
				res.push(tmp);
				tmp = [];
			}
			tmp.push(arr[i]);
		}
		if (tmp.length) {
			if (fill) for (let i = tmp.length; i < n; i++) tmp.push(fill);
			res.push(tmp);
		}
		return res;
	},
	capitalize(v) {
		const s = toStr(v).toLowerCase();
		return s.charAt(0).toUpperCase() + s.slice(1);
	},
	default: (v, [def, bool]) => (bool ? v || def : v !== undefined ? v : def),
	dump: (v, [spaces]) => JSON.stringify(v, null, spaces as number | undefined),
	escape: (v) => escapeHtml(v === null || v === undefined ? "" : String(v)),
	first: (v) => asArray(v)[0],
	float(v, [def]) {
		const n = parseFloat(String(v));
		return Number.isNaN(n) ? def : n;
	},
	groupby(input, [attr]) {
		const get = attrGetter(attr);
		const result: Record<string, unknown[]> = {};
		for (const item of asArray(input)) {
			const key = String(get(item));
			if (BLOCKED_KEYS.has(key)) continue;
			(result[key] ??= []).push(item);
		}
		return result;
	},
	int(v, [def]) {
		const n = parseInt(String(v), 10);
		return Number.isNaN(n) ? def : n;
	},
	join(input, [del, attr]) {
		let arr = asArray(input);
		if (attr) arr = arr.map(attrGetter(attr));
		return arr.join(typeof del === "string" ? del : del ? String(del) : "");
	},
	last: (v) => {
		const arr = asArray(v);
		return arr[arr.length - 1];
	},
	length(v) {
		const value = normalize(v, "");
		if (typeof value === "object" && value !== null && (value instanceof Map || value instanceof Set)) return value.size;
		if (isPlainObject(value)) return Object.keys(value).length;
		const len = (value as { length?: unknown }).length;
		return typeof len === "number" ? len : 0;
	},
	list(v, _a, _k, line) {
		if (typeof v === "string") return v.split("");
		if (Array.isArray(v)) {
			const items: unknown[] = v;
			return items;
		}
		if (isPlainObject(v)) return Object.entries(v).map(([key, value]) => ({ key, value }));
		throw new TemplateError("list filter: type not iterable", line, "filter list");
	},
	lower: (v) => toStr(v).toLowerCase(),
	map(input, args, kwargs, line) {
		const arr = asArray(input);
		if ("attribute" in kwargs) {
			const get = attrGetter(kwargs.attribute);
			return arr.map((item) => {
				const value = get(item);
				return value === undefined && "default" in kwargs ? kwargs.default : value;
			});
		}
		const [name, ...rest] = args;
		const fn = typeof name === "string" ? FILTERS[name] : undefined;
		if (!fn) throw new TemplateError(`map needs attribute="..." or the name of a filter, got "${String(name)}"`, line, "filter map");
		return arr.map((item) => fn.call(this, item, rest, {}, line));
	},
	nl2br: (v) => (v === null || v === undefined ? "" : String(v).replace(/\r\n|\n/g, "<br />\n")),
	rejectattr: (input, [attr]) => asArray(input).filter((item) => !attrGetter(attr)(item)),
	replace(input, [old, replacement, maxCount]) {
		if (old instanceof RegExp) return typeof input === "string" ? input.replace(old, String(replacement)) : input;
		let str = input;
		let needle: string;
		if (typeof old === "number") needle = String(old);
		else if (typeof old === "string") needle = old;
		else return str;
		if (typeof str === "number") str = String(str);
		if (typeof str !== "string") return str;
		const rep = String(replacement);
		if (needle === "") return rep + str.split("").join(rep) + rep;
		const max = typeof maxCount === "number" ? maxCount : -1;
		let next = str.indexOf(needle);
		if (max === 0 || next === -1) return str;
		let res = "";
		let pos = 0;
		let count = 0;
		while (next > -1 && (max === -1 || count < max)) {
			res += str.substring(pos, next) + rep;
			pos = next + needle.length;
			count++;
			next = str.indexOf(needle, pos);
		}
		if (pos < str.length) res += str.substring(pos);
		return res;
	},
	reverse(v) {
		if (typeof v === "string") return v.split("").reverse().join("");
		return asArray(v).slice().reverse();
	},
	round(v, [precision, method]) {
		const factor = Math.pow(10, Number(precision || 0));
		const rounder = method === "ceil" ? Math.ceil : method === "floor" ? Math.floor : Math.round;
		return rounder((v as number) * factor) / factor;
	},
	safe: (v) => (v === null || v === undefined ? "" : String(v)),
	selectattr: (input, [attr]) => asArray(input).filter((item) => !!attrGetter(attr)(item)),
	slice(input, [slices, fill]) {
		const arr = asArray(input);
		const n = Number(slices);
		const size = Math.floor(arr.length / n);
		const extra = arr.length % n;
		const res: unknown[][] = [];
		let offset = 0;
		for (let i = 0; i < n; i++) {
			const start = offset + i * size;
			if (i < extra) offset++;
			const end = offset + (i + 1) * size;
			const part = arr.slice(start, end);
			if (fill && i >= extra) part.push(fill);
			res.push(part);
		}
		return res;
	},
	sort(input, args, kwargs) {
		const reversed = args[0] ?? kwargs.reverse;
		const caseSens = args[1] ?? kwargs.case_sensitive;
		const attr = args[2] ?? kwargs.attribute;
		const get = attrGetter(attr);
		const arr = asArray(input).slice();
		arr.sort((a, b) => {
			let x = attr ? get(a) : a;
			let y = attr ? get(b) : b;
			if (!caseSens && typeof x === "string" && typeof y === "string") {
				x = x.toLowerCase();
				y = y.toLowerCase();
			}
			if ((x as number) < (y as number)) return reversed ? 1 : -1;
			if ((x as number) > (y as number)) return reversed ? -1 : 1;
			return 0;
		});
		return arr;
	},
	string: (v) => String(v),
	striptags(v, [preserveLinebreaks]) {
		const input = toStr(v);
		const trimmed = input.replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>|<!--[\s\S]*?-->/gi, "").replace(/^\s*|\s*$/g, "");
		if (preserveLinebreaks) {
			return trimmed.replace(/^ +| +$/gm, "").replace(/ +/g, " ").replace(/(\r\n)/g, "\n").replace(/\n\n\n+/g, "\n\n");
		}
		return trimmed.replace(/\s+/gi, " ");
	},
	title: (v) =>
		toStr(v)
			.split(" ")
			.map((w) => {
				const s = w.toLowerCase();
				return s.charAt(0).toUpperCase() + s.slice(1);
			})
			.join(" "),
	trim: (v) => String(v).replace(/^\s*|\s*$/g, ""),
	truncate(v, [length, killwords, end]) {
		let input = toStr(v);
		const len = Number(length) || 255;
		if (input.length <= len) return input;
		if (killwords) input = input.substring(0, len);
		else {
			let idx = input.lastIndexOf(" ", len);
			if (idx === -1) idx = len;
			input = input.substring(0, idx);
		}
		return input + (end !== undefined && end !== null ? String(end) : "...");
	},
	upper: (v) => toStr(v).toUpperCase(),
	urlencode(v) {
		if (typeof v === "string") return encodeURIComponent(v);
		const pairs = Array.isArray(v) ? v : Object.entries(v as Record<string, unknown>);
		return pairs.map((p) => {
			const [k, val] = p as [unknown, unknown];
			return `${encodeURIComponent(String(k))}=${encodeURIComponent(String(val))}`;
		}).join("&");
	},
	wordcount(v) {
		const s = toStr(v);
		const words = s ? s.match(/\w+/g) : null;
		return words ? words.length : null;
	},
};
FILTERS.d = FILTERS.default as FilterFn;
FILTERS.e = FILTERS.escape as FilterFn;

export const SUPPORTED_FILTERS = Object.keys(FILTERS).sort();

const GLOBALS: Record<string, unknown> = {
	range(start: number, stop?: number, step = 1): number[] {
		if (stop === undefined) {
			stop = start;
			start = 0;
		}
		const out: number[] = [];
		if (step > 0) for (let i = start; i < stop; i += step) out.push(i);
		else if (step < 0) for (let i = start; i > stop; i += step) out.push(i);
		return out;
	},
};

/** Hands persist blocks from the existing note to the renderer and records what it used. */
export interface PersistState {
	existing: Map<string, string>;
	used: Set<string>;
}

/** Combines a persist block's saved text with newly rendered text from the template. */
export function mergePersist(existing: string | undefined, rendered: string): string {
	if (existing === undefined) return rendered;
	if (!rendered.trim()) return existing;
	return existing.replace(/\s*$/, "") + "\n" + rendered.replace(/^[ \t]*\r?\n/, "");
}

interface CompiledTemplate {
	path: string;
	nodes: Node[];
}

export class Interpreter {
	private out: string[] = [];
	constructor(
		private engine: TemplateEngine,
		private context: Record<string, unknown>,
		private persist: PersistState | null,
	) {}

	run(tpl: CompiledTemplate, frame: Frame, stack: string[]): string {
		const saved = this.out;
		this.out = [];
		try {
			this.nodes(tpl.nodes, frame, tpl.path, stack);
			return this.out.join("");
		} catch (e) {
			if (e instanceof TemplateError && !e.path) e.path = tpl.path;
			throw e;
		} finally {
			this.out = saved;
		}
	}

	private nodes(nodes: Node[], frame: Frame, path: string, stack: string[]): void {
		for (const n of nodes) this.node(n, frame, path, stack);
	}

	private capture(nodes: Node[], frame: Frame, path: string, stack: string[]): string {
		const saved = this.out;
		this.out = [];
		try {
			this.nodes(nodes, frame, path, stack);
			return this.out.join("");
		} finally {
			this.out = saved;
		}
	}

	private node(n: Node, frame: Frame, path: string, stack: string[]): void {
		switch (n.k) {
			case "text":
				this.out.push(n.v);
				return;
			case "out":
				this.out.push(output(this.eval(n.e, frame, n.line)));
				return;
			case "if": {
				for (const b of n.branches) {
					if (this.eval(b.cond, frame, n.line)) {
						this.nodes(b.body, frame, path, stack);
						return;
					}
				}
				if (n.else_) this.nodes(n.else_, frame, path, stack);
				return;
			}
			case "for":
				this.forLoop(n, frame, path, stack);
				return;
			case "set": {
				const value = n.value ? this.eval(n.value, frame, n.line) : this.capture(n.body ?? [], frame, path, stack);
				for (const name of n.names) frame.set(name, value, true);
				return;
			}
			case "include": {
				const target = this.eval(n.e, frame, n.line);
				const tpl = this.engine.resolveInclude(String(target), path);
				if (!tpl) {
					if (n.ignoreMissing) return;
					throw new TemplateError(`Included template "${String(target)}" was not found`, n.line, "include");
				}
				if (stack.includes(tpl.path)) {
					throw new TemplateError(`Include cycle: ${[...stack, tpl.path].join(" → ")}`, n.line, "include");
				}
				this.out.push(this.run(tpl, frame.push(true), [...stack, tpl.path]));
				return;
			}
			case "persist": {
				const id = String(this.eval(n.id, frame, n.line)).trim();
				if (!id || /%%|\n/.test(id)) throw new TemplateError("A persist block needs a one-line name without %%", n.line, "persist");
				const rendered = this.capture(n.body, frame, path, stack);
				const p = this.persist;
				if (p) {
					if (p.used.has(id)) throw new TemplateError(`The persist block "${id}" appears twice`, n.line, "persist");
					p.used.add(id);
				}
				const inner = mergePersist(p?.existing.get(id), rendered);
				this.out.push(`%% begin ${id} %%${inner}%% end ${id} %%`);
				return;
			}
		}
	}

	private forLoop(n: Extract<Node, { k: "for" }>, outer: Frame, path: string, stack: string[]): void {
		const frame = outer.push();
		let arr = this.eval(n.iter, frame, n.line);
		let len = 0;
		if (arr) {
			if (typeof arr === "object" && !Array.isArray(arr) && Symbol.iterator in arr) arr = Array.from(arr as Iterable<unknown>);
			const bind = (i: number, total: number) => {
				frame.set("loop", {
					index: i + 1,
					index0: i,
					revindex: total - i,
					revindex0: total - i - 1,
					first: i === 0,
					last: i === total - 1,
					length: total,
				});
			};
			if (Array.isArray(arr) || typeof arr === "string") {
				const items: ArrayLike<unknown> = arr;
				len = items.length;
				for (let i = 0; i < items.length; i++) {
					const item = items[i];
					if (n.names.length > 1) {
						n.names.forEach((name, u) => frame.set(name, (item as Record<number, unknown> | null | undefined)?.[u]));
					} else frame.set(n.names[0] ?? "", item);
					bind(i, items.length);
					this.nodes(n.body, frame, path, stack);
				}
			} else if (n.names.length > 1 && typeof arr === "object") {
				const obj = arr as Record<string, unknown>;
				const keys = Object.keys(obj);
				len = keys.length;
				keys.forEach((key, i) => {
					frame.set(n.names[0] ?? "", key);
					frame.set(n.names[1] ?? "", obj[key]);
					bind(i, keys.length);
					this.nodes(n.body, frame, path, stack);
				});
			}
		}
		if (n.else_ && !len) this.nodes(n.else_, frame, path, stack);
	}

	eval(e: Expr, frame: Frame, line: number): unknown {
		switch (e.k) {
			case "lit":
				return e.v;
			case "regex":
				try {
					return new RegExp(e.src, e.flags);
				} catch {
					throw new TemplateError(`Invalid regular expression r/${e.src}/`, line, "regex");
				}
			case "name": {
				const v = frame.lookup(e.n);
				if (v !== undefined) return v;
				if (hasOwn(this.context, e.n)) return this.context[e.n];
				return hasOwn(GLOBALS, e.n) ? GLOBALS[e.n] : undefined;
			}
			case "get": {
				const obj = this.eval(e.obj, frame, line);
				const key = this.eval(e.key, frame, line);
				return this.member(obj, key, line);
			}
			case "call": {
				const fn = this.eval(e.fn, frame, line);
				if (!fn) throw new TemplateError(`Unable to call \`${e.label}\`, which is undefined or falsey`, line, e.label);
				if (typeof fn !== "function") throw new TemplateError(`Unable to call \`${e.label}\`, which is not a function`, line, e.label);
				const args = e.args.map((a) => this.eval(a, frame, line));
				const kwNames = Object.keys(e.kwargs);
				if (kwNames.length) {
					const kw: Record<string, unknown> = { __keywords: true };
					for (const k of kwNames) kw[k] = this.eval(e.kwargs[k] as Expr, frame, line);
					args.push(kw);
				}
				try {
					return (fn as (...a: unknown[]) => unknown)(...args);
				} catch (err) {
					if (err instanceof TemplateError) throw err;
					throw new TemplateError(`${e.label}() failed: ${err instanceof Error ? err.message : String(err)}`, line, e.label);
				}
			}
			case "filter": {
				const fn = FILTERS[e.name];
				if (!fn) throw new TemplateError(`Unknown filter "${e.name}"`, line, `filter ${e.name}`);
				const input = this.eval(e.input, frame, line);
				const args = e.args.map((a) => this.eval(a, frame, line));
				const kwargs: Record<string, unknown> = {};
				for (const k of Object.keys(e.kwargs)) kwargs[k] = this.eval(e.kwargs[k] as Expr, frame, line);
				try {
					return fn.call(this, input, args, kwargs, line);
				} catch (err) {
					if (err instanceof TemplateError) throw err;
					throw new TemplateError(`The ${e.name} filter failed: ${err instanceof Error ? err.message : String(err)}`, line, `filter ${e.name}`);
				}
			}
			case "unary": {
				const x = this.eval(e.x, frame, line) as number;
				return e.op === "-" ? -x : +x;
			}
			case "bin": {
				const a = this.eval(e.a, frame, line) as number;
				const b = this.eval(e.b, frame, line) as number;
				switch (e.op) {
					case "+":
						return a + b;
					case "-":
						return a - b;
					case "*":
						return a * b;
					case "/":
						return a / b;
					case "//":
						return Math.floor(a / b);
					case "%":
						return a % b;
					case "**":
						return Math.pow(a, b);
					default:
						// Nunjucks compiles ~ to "" + a + b, so null and undefined print as words.
						return "" + String(a) + String(b);
				}
			}
			case "compare": {
				let left = this.eval(e.first, frame, line);
				let result = true;
				for (const { op, x } of e.rest) {
					const right = this.eval(x, frame, line);
					result = compare(op, left, right);
					left = result;
				}
				return result;
			}
			case "and": {
				const a = this.eval(e.a, frame, line);
				return a ? this.eval(e.b, frame, line) : a;
			}
			case "or": {
				const a = this.eval(e.a, frame, line);
				return a ? a : this.eval(e.b, frame, line);
			}
			case "not":
				return !this.eval(e.x, frame, line);
			case "in": {
				const key = this.eval(e.a, frame, line);
				const val = this.eval(e.b, frame, line);
				if (Array.isArray(val)) return val.indexOf(key) !== -1;
				if (typeof val === "string") return val.indexOf(String(key)) !== -1;
				if (typeof val === "object" && val !== null) return String(key) in val;
				throw new TemplateError(`Cannot use "in" operator to search for "${String(key)}" in unexpected types.`, line, "in");
			}
			case "is": {
				const test = TESTS[e.test];
				if (!test) throw new TemplateError(`Unknown test "${e.test}"`, line, `is ${e.test}`);
				const x = this.eval(e.x, frame, line);
				const arg = e.args[0] ? this.eval(e.args[0], frame, line) : undefined;
				return test(x, arg);
			}
			case "cond":
				return this.eval(e.cond, frame, line) ? this.eval(e.a, frame, line) : e.b ? this.eval(e.b, frame, line) : "";
			case "array":
				return e.items.map((x) => this.eval(x, frame, line));
			case "dict": {
				const obj: Record<string, unknown> = {};
				for (const [k, v] of e.pairs) {
					const key = String(this.eval(k, frame, line));
					checkKey(key, line);
					obj[key] = this.eval(v, frame, line);
				}
				return obj;
			}
		}
	}

	private member(obj: unknown, key: unknown, line: number): unknown {
		if (obj === undefined || obj === null) return undefined;
		checkKey(key, line);
		const k = typeof key === "number" ? key : String(key);
		const holder = obj as Record<string | number, unknown>;
		const value = holder[k];
		if (typeof value === "function") {
			// Method calls are allowed on strings, numbers, arrays, dates and regular expressions.
			const callable = typeof obj !== "object" || Array.isArray(obj) || isMoment(obj) || obj instanceof Date || obj instanceof RegExp;
			if (!callable) return undefined;
			return (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(obj, args);
		}
		if (typeof obj === "object" && !Array.isArray(obj) && typeof k === "string" && !hasOwn(obj, k) && !isMoment(obj)) {
			// Only own properties of data objects; nothing inherited from Object.prototype.
			return undefined;
		}
		return value;
	}
}

function compare(op: string, a: unknown, b: unknown): boolean {
	switch (op) {
		case "==":
			// Nunjucks compiles == to JavaScript's loose equality.
			// eslint-disable-next-line eqeqeq -- Nunjucks compiles == to loose equality, so templates rely on it
			return a == b;
		case "===":
			return a === b;
		case "!=":
			// eslint-disable-next-line eqeqeq -- Nunjucks compiles != to loose inequality, so templates rely on it
			return a != b;
		case "!==":
			return a !== b;
		case "<":
			return (a as number) < (b as number);
		case ">":
			return (a as number) > (b as number);
		case "<=":
			return (a as number) <= (b as number);
		default:
			return (a as number) >= (b as number);
	}
}

/** Reads template files for include; returns null when a file does not exist. */
export interface TemplateSource {
	read(path: string): Promise<string | null>;
}

export class TemplateEngine {
	private cache = new Map<string, CompiledTemplate>();
	constructor(
		private source: TemplateSource,
		private options: EngineOptions = {},
	) {}

	static parse(src: string, path: string, options: EngineOptions = {}): CompiledTemplate {
		try {
			const nodes = new TemplateParser(lex(src, options), (name) => name in FILTERS).parse();
			return { path, nodes };
		} catch (e) {
			if (e instanceof TemplateError && !e.path) e.path = path;
			throw e;
		}
	}

	/** Candidate paths for an include: the vault root first, then relative to the including template. */
	static includeCandidates(target: string, from: string): string[] {
		const clean = target.replace(/^\/+/, "");
		const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
		const out: string[] = [];
		const add = (p: string) => {
			const norm = normalizeRelative(p);
			if (norm && !out.includes(norm)) out.push(norm);
			if (norm && !/\.[A-Za-z0-9]+$/.test(norm) && !out.includes(`${norm}.md`)) out.push(`${norm}.md`);
		};
		add(clean);
		if (dir) add(`${dir}/${clean}`);
		return out;
	}

	resolveInclude(target: string, from: string): CompiledTemplate | null {
		for (const candidate of TemplateEngine.includeCandidates(target, from)) {
			const hit = this.cache.get(candidate);
			if (hit) return hit;
		}
		return null;
	}

	/** Loads a template and every template it includes with a literal path, checking for cycles. */
	async load(path: string, src?: string): Promise<CompiledTemplate> {
		const text = src ?? (await this.source.read(path));
		if (text === null) throw new TemplateError(`Template "${path}" was not found`, 1, "template", path);
		const tpl = TemplateEngine.parse(text, path, this.options);
		this.cache.set(path, tpl);
		await this.preloadIncludes(tpl, [path]);
		return tpl;
	}

	private async preloadIncludes(tpl: CompiledTemplate, stack: string[]): Promise<void> {
		for (const inc of collectIncludes(tpl.nodes)) {
			if (inc.e.k !== "lit" || typeof inc.e.v !== "string") {
				throw new TemplateError("include needs a quoted path, such as {% include \"Templates/annotation.md\" %}", inc.line, "include", tpl.path);
			}
			let found: CompiledTemplate | null = null;
			for (const candidate of TemplateEngine.includeCandidates(inc.e.v, tpl.path)) {
				if (stack.includes(candidate)) {
					throw new TemplateError(`Include cycle: ${[...stack, candidate].join(" → ")}`, inc.line, "include", tpl.path);
				}
				const cached = this.cache.get(candidate);
				if (cached) {
					found = cached;
					break;
				}
				const text = await this.source.read(candidate);
				if (text === null) continue;
				found = TemplateEngine.parse(text, candidate, this.options);
				this.cache.set(candidate, found);
				await this.preloadIncludes(found, [...stack, candidate]);
				break;
			}
			if (!found && !inc.ignoreMissing) {
				throw new TemplateError(`Included template "${inc.e.v}" was not found (looked in the vault root, then next to ${tpl.path})`, inc.line, "include", tpl.path);
			}
		}
	}

	render(tpl: CompiledTemplate, context: Record<string, unknown>, persist: PersistState | null = null): string {
		const interp = new Interpreter(this, context, persist);
		return interp.run(tpl, new Frame(), [tpl.path]);
	}

	async renderString(src: string, context: Record<string, unknown>, path = "(inline)", persist: PersistState | null = null): Promise<string> {
		const tpl = await this.load(path, src);
		return this.render(tpl, context, persist);
	}
}

function normalizeRelative(path: string): string {
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (!parts.length) return "";
			parts.pop();
		} else parts.push(part);
	}
	return parts.join("/");
}

function collectIncludes(nodes: Node[]): Extract<Node, { k: "include" }>[] {
	const out: Extract<Node, { k: "include" }>[] = [];
	const walk = (list: Node[]) => {
		for (const n of list) {
			if (n.k === "include") out.push(n);
			else if (n.k === "if") {
				n.branches.forEach((b) => walk(b.body));
				if (n.else_) walk(n.else_);
			} else if (n.k === "for") {
				walk(n.body);
				if (n.else_) walk(n.else_);
			} else if (n.k === "set" && n.body) walk(n.body);
			else if (n.k === "persist") walk(n.body);
		}
	};
	walk(nodes);
	return out;
}

/* ================================================================== */
/* Preservation: persist blocks, import footer, frontmatter merge      */
/* ================================================================== */

/** A note whose markers or footer cannot be read safely. It is skipped, never overwritten. */
export class AmbiguousNoteError extends Error {
	line: number;
	constructor(message: string, line: number) {
		super(message);
		this.line = line;
	}
}

function lineAt(text: string, offset: number): number {
	return countLines(text.slice(0, offset)) + 1;
}

const PERSIST_MARKER = /%%[ \t]*(begin|end)[ \t]+(.*?)[ \t]*%%/g;

/** Reads every `%% begin id %%` … `%% end id %%` block. Throws when the markers are ambiguous. */
export function parsePersistBlocks(content: string): Map<string, string> {
	const blocks = new Map<string, string>();
	let open: { id: string; start: number; line: number } | null = null;
	PERSIST_MARKER.lastIndex = 0;
	for (let m = PERSIST_MARKER.exec(content); m; m = PERSIST_MARKER.exec(content)) {
		const kind = m[1];
		const id = m[2] ?? "";
		const line = lineAt(content, m.index);
		if (!id) throw new AmbiguousNoteError(`A persist marker has no name`, line);
		if (kind === "begin") {
			if (open) throw new AmbiguousNoteError(`"%% begin ${id} %%" is nested inside "${open.id}", which starts on line ${open.line}`, line);
			if (blocks.has(id)) throw new AmbiguousNoteError(`The persist block "${id}" appears more than once`, line);
			open = { id, start: m.index + m[0].length, line };
		} else {
			if (!open) throw new AmbiguousNoteError(`"%% end ${id} %%" has no matching begin marker`, line);
			if (open.id !== id) throw new AmbiguousNoteError(`"%% end ${id} %%" closes "${open.id}", which starts on line ${open.line}`, line);
			blocks.set(id, content.slice(open.start, m.index));
			open = null;
		}
	}
	if (open) throw new AmbiguousNoteError(`"%% begin ${open.id} %%" is never closed`, open.line);
	return blocks;
}

const FOOTER_LINE = /^[ \t]*%%[ \t]*(Import|Export) Date:[ \t]*(.*?)[ \t]*%%[ \t]*$/gm;

/** Reads the last import footer. Returns null when there is none; throws when its date is malformed. */
export function parseImportFooter(content: string): Moment | null {
	let last: RegExpExecArray | null = null;
	FOOTER_LINE.lastIndex = 0;
	for (let m = FOOTER_LINE.exec(content); m; m = FOOTER_LINE.exec(content)) last = m;
	if (!last) return null;
	const value = last[2] ?? "";
	const date = moment(value, moment.ISO_8601, true);
	if (!date.isValid()) throw new AmbiguousNoteError(`The ${last[1] ?? "Import"} Date "${value}" is not a date Zotero Relay can read`, lineAt(content, last.index));
	return date;
}

export function stripImportFooters(content: string): string {
	return content.replace(FOOTER_LINE, "").replace(/\s+$/, "");
}

export function footerLine(date: Moment): string {
	return `%% Import Date: ${date.format()} %%`;
}

/** Splits a note into its YAML frontmatter (without the fences) and the body after it. */
export function splitFrontmatter(text: string): { yaml: string | null; body: string } {
	const m = /^---\r?\n([\s\S]*?)\r?\n?---[ \t]*(\r?\n|$)/.exec(text);
	if (!m) return { yaml: null, body: text };
	return { yaml: m[1] ?? "", body: text.slice(m[0].length) };
}

interface YamlEntry {
	key: string;
	raw: string;
}

/** Splits YAML into top-level entries, keeping each entry's original text. */
export function yamlEntries(yaml: string): { preamble: string; entries: YamlEntry[] } {
	const entries: YamlEntry[] = [];
	let preamble = "";
	for (const line of yaml.split(/\r?\n/)) {
		const m = /^(?:"([^"]+)"|'([^']+)'|([^\s#:'"-][^:]*?|-[^\s:][^:]*?))[ \t]*:(?:[ \t]|$)/.exec(line);
		if (m) entries.push({ key: (m[1] ?? m[2] ?? m[3] ?? "").trim(), raw: line });
		else {
			const current = entries[entries.length - 1];
			if (current) current.raw += "\n" + line;
			else preamble += (preamble ? "\n" : "") + line;
		}
	}
	return { preamble, entries };
}

export interface Identity {
	"zotero-key": string;
	"zotero-library": string;
	citekey: string;
	doi: string;
	"zotero-uri": string;
	"zotero-web": string;
	"zotero-format"?: string;
}

export const IDENTITY_KEYS: (keyof Identity)[] = ["zotero-key", "zotero-library", "citekey", "doi", "zotero-uri", "zotero-web", "zotero-format"];

/**
 * Builds the note's frontmatter: the template's entries, the identity keys, and any
 * property from the previous version of the note that the template does not set.
 */
export function mergeFrontmatter(renderedYaml: string | null, oldYaml: string | null, identity: Identity): { yaml: string; kept: number } {
	const fresh = yamlEntries(renderedYaml ?? "");
	const out: YamlEntry[] = fresh.entries.filter((e) => !IDENTITY_KEYS.includes(e.key as keyof Identity));
	for (const key of IDENTITY_KEYS) {
		const value = identity[key];
		if (!value) continue;
		out.push({ key, raw: `${key}: ${JSON.stringify(value)}` });
	}
	let kept = 0;
	if (oldYaml !== null) {
		const present = new Set(out.map((e) => e.key));
		for (const e of yamlEntries(oldYaml).entries) {
			if (present.has(e.key) || IDENTITY_KEYS.includes(e.key as keyof Identity)) continue;
			out.push({ key: e.key, raw: e.raw.replace(/\s+$/, "") });
			present.add(e.key);
			kept++;
		}
	}
	const lines = [fresh.preamble, ...out.map((e) => e.raw.replace(/\s+$/, ""))].filter((l) => l !== "");
	return { yaml: lines.join("\n"), kept };
}

export interface ComposeStats {
	blocksKept: number;
	orphanBlocks: string[];
	propertiesKept: number;
}

/**
 * Assembles the final note from a successful render. Persist blocks from the old note that
 * the template no longer produces are appended rather than dropped.
 */
export function composeNote(rendered: string, old: string | null, oldBlocks: Map<string, string>, used: Set<string>, identity: Identity, importDate: Moment): { content: string; stats: ComposeStats } {
	const renderedParts = splitFrontmatter(rendered);
	const oldParts = old === null ? null : splitFrontmatter(old);
	const fm = mergeFrontmatter(renderedParts.yaml, oldParts ? oldParts.yaml : null, identity);
	let body = stripImportFooters(renderedParts.body);
	// The template's own markers must be well formed too, or the next import would be ambiguous.
	try {
		parsePersistBlocks(body);
	} catch (e) {
		if (e instanceof AmbiguousNoteError) throw new TemplateError(`The rendered note has broken persist markers: ${e.message}`, e.line, "persist");
		throw e;
	}
	const orphans = [...oldBlocks.keys()].filter((id) => !used.has(id));
	if (orphans.length) {
		body += "\n\n%% Zotero Relay kept these persist blocks because the template no longer has them. %%\n";
		body += orphans.map((id) => `%% begin ${id} %%${oldBlocks.get(id) ?? ""}%% end ${id} %%`).join("\n\n");
	}
	const content = `---\n${fm.yaml}\n---\n${body.replace(/^\s*\n/, "\n").replace(/\s+$/, "")}\n\n${footerLine(importDate)}\n`;
	const blocksKept = [...used].filter((id) => oldBlocks.has(id)).length + orphans.length;
	return { content, stats: { blocksKept, orphanBlocks: orphans, propertiesKept: fm.kept } };
}

/* ================================================================== */
/* Paths                                                               */
/* ================================================================== */

/** Cleans a rendered output path so it is legal on every platform and stays inside the vault. */
export function cleanNotePath(rendered: string): string {
	const segments = rendered
		.replace(/\\/g, "/")
		.split("/")
		.map((seg) =>
			seg
				// eslint-disable-next-line no-control-regex -- control characters are illegal in file names and must be stripped
				.replace(/[:*?"<>|\u0000-\u001f]/g, "")
				.replace(/\s+/g, " ")
				.replace(/^[\s.]+/, "")
				.replace(/[\s.]+$/, ""),
		)
		.filter((seg) => seg && seg !== "..");
	let path = segments.join("/");
	if (!path) return "";
	if (!/\.md$/i.test(path)) path += ".md";
	return path;
}

export function withNumericSuffix(path: string, n: number): string {
	return path.replace(/(\.md)$/i, ` ${n}$1`);
}

/* ================================================================== */
/* Zotero API client                                                   */
/* ================================================================== */

export type ErrorKind = "not-running" | "local-off" | "key-rejected" | "no-permission" | "rate-limited" | "offline" | "no-key" | "not-found" | "http";

export class ZoteroError extends Error {
	kind: ErrorKind;
	constructor(kind: ErrorKind, message: string) {
		super(message);
		this.kind = kind;
	}
}

export const ERROR_TEXT: Record<ErrorKind, string> = {
	"not-running": "Zotero is not running on this computer. Open Zotero, or add a web API key to read your library from zotero.org.",
	"local-off": "Zotero is running, but local access is switched off. In Zotero, open Settings › Advanced and tick “Allow other applications on this computer to communicate with Zotero”.",
	"key-rejected": "zotero.org rejected the web API key (401). Check the key in Zotero Relay's settings.",
	"no-permission": "The web API key has no permission for this library. Give the key read access to the group on zotero.org.",
	"rate-limited": "zotero.org is limiting requests. Zotero Relay waited and retried, but the limit is still in place; try again in a minute.",
	offline: "zotero.org cannot be reached. Check your internet connection.",
	"no-key": "Zotero desktop isn't available and there's no web API key. Open Zotero on this computer, or add a web API key in Zotero Relay's settings.",
	"not-found": "Zotero could not find that item. It may have been deleted, or not synced to zotero.org yet.",
	http: "Zotero returned an unexpected error.",
};

export interface Library {
	type: "user" | "group";
	id: string;
	name: string;
}

export const USER_LIBRARY: Library = { type: "user", id: "0", name: "My library" };

export function libraryTag(lib: Library): string {
	return lib.type === "user" ? "user" : `group:${lib.id}`;
}

export function libraryFromTag(tag: string): Library | null {
	if (tag === "user") return USER_LIBRARY;
	const m = /^group:(\d+)$/.exec(tag);
	return m && m[1] ? { type: "group", id: m[1], name: `Group ${m[1]}` } : null;
}

/** One Zotero item as the API returns it. */
export interface ZItem {
	key: string;
	version?: number;
	library?: { type?: string; id?: number; name?: string };
	links?: Record<string, { href?: string; type?: string } | undefined>;
	meta?: { creatorSummary?: string; parsedDate?: string; numChildren?: number };
	data: Record<string, unknown> & { key: string; itemType: string };
	bib?: string;
	citation?: string;
}

export interface HttpResponse {
	status: number;
	headers: Record<string, string>;
	text: string;
}

export type HttpFn = (url: string, headers: Record<string, string>) => Promise<HttpResponse>;

export const obsidianHttp: HttpFn = async (url, headers) => {
	const r = await requestUrl({ url, headers, throw: false });
	const lower: Record<string, string> = {};
	for (const [k, v] of Object.entries(r.headers ?? {})) lower[k.toLowerCase()] = v;
	return { status: r.status, headers: lower, text: r.text };
};

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Runs at most `max` tasks at once. */
export class Limiter {
	private active = 0;
	private queue: (() => void)[] = [];
	constructor(private max: number) {}
	async run<T>(task: () => Promise<T>): Promise<T> {
		if (this.active >= this.max) await new Promise<void>((resolve) => this.queue.push(resolve));
		this.active++;
		try {
			return await task();
		} finally {
			this.active--;
			this.queue.shift()?.();
		}
	}
}

function classifyNetworkError(e: unknown, local: boolean): ZoteroError {
	const msg = e instanceof Error ? e.message : String(e);
	if (local) return new ZoteroError("not-running", ERROR_TEXT["not-running"]);
	if (/INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|ENOTFOUND|ENETUNREACH|NETWORK_CHANGED|EAI_AGAIN|offline/i.test(msg)) {
		return new ZoteroError("offline", ERROR_TEXT.offline);
	}
	return new ZoteroError("offline", `${ERROR_TEXT.offline} (${msg})`);
}

export const LOCAL_BASE = "http://localhost:23119/api";
export const WEB_BASE = "https://api.zotero.org";

/** A Zotero source for one operation: Zotero desktop's local API or the zotero.org web API. */
export class ZoteroClient {
	private limiter = new Limiter(4);
	private backoffUntil = 0;
	requestCount = 0;

	constructor(
		readonly kind: "local" | "web",
		readonly userId: string,
		private apiKey: string,
		private http: HttpFn = obsidianHttp,
		private wait: (ms: number) => Promise<void> = sleep,
	) {}

	get base(): string {
		return this.kind === "local" ? LOCAL_BASE : WEB_BASE;
	}

	prefix(lib: Library): string {
		return lib.type === "user" ? `/users/${this.kind === "local" ? "0" : this.userId}` : `/groups/${lib.id}`;
	}

	async request(path: string, params: Record<string, string | number | undefined> = {}): Promise<HttpResponse> {
		const query = Object.entries(params)
			.filter(([, v]) => v !== undefined && v !== "")
			.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
			.join("&");
		const url = `${this.base}${path}${query ? `?${query}` : ""}`;
		const headers: Record<string, string> = { "Zotero-API-Version": "3" };
		if (this.kind === "web" && this.apiKey) headers["Zotero-API-Key"] = this.apiKey;
		return this.limiter.run(async () => {
			for (let attempt = 0; ; attempt++) {
				const now = Date.now();
				if (this.backoffUntil > now) await this.wait(this.backoffUntil - now);
				let res: HttpResponse;
				try {
					this.requestCount++;
					res = await this.http(url, headers);
				} catch (e) {
					throw classifyNetworkError(e, this.kind === "local");
				}
				const backoff = Number(res.headers["backoff"]);
				if (backoff > 0) this.backoffUntil = Math.max(this.backoffUntil, Date.now() + backoff * 1000);
				if ((res.status === 429 || res.status === 503) && attempt < 3) {
					const retry = Number(res.headers["retry-after"]);
					await this.wait((retry > 0 ? retry : 2 ** attempt * 2) * 1000);
					continue;
				}
				if (res.status >= 200 && res.status < 300) return res;
				throw this.httpError(res);
			}
		});
	}

	private httpError(res: HttpResponse): ZoteroError {
		if (res.status === 403 && this.kind === "local") return new ZoteroError("local-off", ERROR_TEXT["local-off"]);
		if (res.status === 401) return new ZoteroError("key-rejected", ERROR_TEXT["key-rejected"]);
		if (res.status === 403) return new ZoteroError("no-permission", ERROR_TEXT["no-permission"]);
		if (res.status === 404) return new ZoteroError("not-found", ERROR_TEXT["not-found"]);
		if (res.status === 429 || res.status === 503) return new ZoteroError("rate-limited", ERROR_TEXT["rate-limited"]);
		const detail = res.text ? `: ${res.text.slice(0, 200)}` : "";
		return new ZoteroError("http", `Zotero returned ${res.status}${detail}`);
	}

	async getJson<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
		const res = await this.request(path, params);
		try {
			return JSON.parse(res.text) as T;
		} catch {
			throw new ZoteroError("http", `Zotero sent a response that is not JSON for ${path}`);
		}
	}

	/** Follows pages with an explicit limit until every result has arrived. */
	async getAll<T>(path: string, params: Record<string, string | number | undefined> = {}, limit = 100, isCancelled: () => boolean = () => false): Promise<T[]> {
		const out: T[] = [];
		for (let start = 0; ; start += limit) {
			if (isCancelled()) throw new CancelledError();
			const res = await this.request(path, { ...params, limit, start });
			const page = JSON.parse(res.text) as T[];
			out.push(...page);
			const total = Number(res.headers["total-results"]);
			if (page.length < limit || (total > 0 && out.length >= total)) return out;
		}
	}

	async search(lib: Library, query: string): Promise<ZItem[]> {
		return (await this.searchPage(lib, query, 0)).items;
	}

	/** One page of search results (50 by default) and where the next page starts, if there is one. */
	async searchPage(lib: Library, query: string, start: number, limit = 50): Promise<{ items: ZItem[]; total: number; next: number | null }> {
		const res = await this.request(`${this.prefix(lib)}/items/top`, {
			q: query,
			qmode: "titleCreatorYear",
			limit,
			start: start || undefined,
			sort: query ? undefined : "dateModified",
			direction: query ? undefined : "desc",
		});
		const page = JSON.parse(res.text) as ZItem[];
		const total = Number(res.headers["total-results"]) || 0;
		const next = page.length === limit && start + limit < total ? start + limit : null;
		return { items: page.filter((i) => !["attachment", "note", "annotation"].includes(i.data.itemType)), total, next };
	}

	async searchEverything(lib: Library, query: string): Promise<ZItem[]> {
		const items = await this.getJson<ZItem[]>(`${this.prefix(lib)}/items`, { q: query, qmode: "everything", limit: 50 });
		return items.filter((i) => !["attachment", "note", "annotation"].includes(i.data.itemType));
	}

	async item(lib: Library, key: string, style?: string, locale?: string): Promise<ZItem> {
		return this.getJson<ZItem>(`${this.prefix(lib)}/items/${encodeURIComponent(key)}`, style ? { include: "data,bib", style, locale } : {});
	}

	/**
	 * Top-level items by key. Zotero's local API also returns child items for /items?itemKey=,
	 * so this asks /items/top and keeps only the keys requested.
	 */
	async items(lib: Library, keys: string[], isCancelled?: () => boolean): Promise<ZItem[]> {
		const out: ZItem[] = [];
		for (let i = 0; i < keys.length; i += 50) {
			if (isCancelled?.()) throw new CancelledError();
			const chunk = keys.slice(i, i + 50);
			const wanted = new Set(chunk);
			const page = await this.getJson<ZItem[]>(`${this.prefix(lib)}/items/top`, { itemKey: chunk.join(","), limit: 50 });
			out.push(...page.filter((it) => wanted.has(it.key)));
		}
		return out;
	}

	async children(lib: Library, key: string): Promise<ZItem[]> {
		return this.getAll<ZItem>(`${this.prefix(lib)}/items/${encodeURIComponent(key)}/children`, {});
	}

	/**
	 * Annotations on an attachment. Zotero's local API leaves annotations out of /children
	 * unless itemType=annotation is asked for, so it always is.
	 */
	async annotations(lib: Library, attachmentKey: string): Promise<ZItem[]> {
		return this.getAll<ZItem>(`${this.prefix(lib)}/items/${encodeURIComponent(attachmentKey)}/children`, { itemType: "annotation" });
	}

	async collections(lib: Library): Promise<Map<string, string>> {
		const list = await this.getAll<{ key: string; data: { name: string } }>(`${this.prefix(lib)}/collections`, {});
		return new Map(list.map((c) => [c.key, c.data.name]));
	}

	async groups(): Promise<Library[]> {
		const list = await this.getAll<{ id: number; data: { name: string } }>(`/users/${this.kind === "local" ? "0" : this.userId}/groups`, {});
		return list.map((g) => ({ type: "group" as const, id: String(g.id), name: g.data.name }));
	}

	/** Formatted bibliography or citations as HTML, in chunks Zotero accepts. */
	async formatted(lib: Library, keys: string[], what: "bib" | "citation", style: string, locale: string): Promise<string[]> {
		const size = this.kind === "local" ? 150 : 50;
		const out: string[] = [];
		for (let i = 0; i < keys.length; i += size) {
			const chunk = keys.slice(i, i + size);
			if (what === "bib") {
				const res = await this.request(`${this.prefix(lib)}/items/top`, { itemKey: chunk.join(","), format: "bib", style, locale, limit: chunk.length });
				out.push(res.text);
			} else {
				const items = await this.getJson<ZItem[]>(`${this.prefix(lib)}/items/top`, { itemKey: chunk.join(","), include: "citation", style, locale, limit: chunk.length });
				const byKey = new Map(items.map((it) => [it.key, it.citation ?? ""]));
				out.push(...chunk.map((k) => byKey.get(k) ?? ""));
			}
		}
		return out;
	}
}

export class CancelledError extends Error {
	constructor() {
		super("Cancelled");
	}
}

export type ConnectionMode = "auto" | "desktop" | "web";

export interface ConnectionResult {
	client: ZoteroClient;
	note: string;
}

/** Probes Zotero desktop with a timeout: 200, 403, or unreachable. */
export async function probeLocal(http: HttpFn, timeoutMs = 750): Promise<"ok" | "off" | "unreachable"> {
	const timeout = new Promise<"unreachable">((resolve) => window.setTimeout(() => resolve("unreachable"), timeoutMs));
	const attempt = (async () => {
		try {
			const res = await http(`${LOCAL_BASE}/users/0/items?limit=1`, { "Zotero-API-Version": "3" });
			if (res.status >= 200 && res.status < 300) return "ok" as const;
			if (res.status === 403) return "off" as const;
			return "unreachable" as const;
		} catch {
			return "unreachable" as const;
		}
	})();
	return Promise.race([attempt, timeout]);
}

export const WEB_NOTE = "Reading from zotero.org: you'll see what was last synced there, and this needs an internet connection.";

/** Picks one source for a whole operation, following the connection mode. */
export async function connect(mode: ConnectionMode, apiKey: string, userId: string, isMobile: boolean, http: HttpFn = obsidianHttp, onLocalOff?: () => void): Promise<ConnectionResult> {
	const web = async (): Promise<ConnectionResult> => {
		if (!apiKey) throw new ZoteroError("no-key", ERROR_TEXT["no-key"]);
		let id = userId;
		if (!id) id = await resolveUserId(apiKey, http);
		return { client: new ZoteroClient("web", id, apiKey, http), note: WEB_NOTE };
	};
	if (mode === "web") return web();
	if (mode === "desktop" || !isMobile) {
		const state = await probeLocal(http);
		if (state === "ok") return { client: new ZoteroClient("local", "0", "", http), note: "" };
		if (mode === "desktop") {
			if (state === "off") throw new ZoteroError("local-off", ERROR_TEXT["local-off"]);
			throw new ZoteroError("not-running", ERROR_TEXT["not-running"]);
		}
		if (state === "off") {
			onLocalOff?.();
			if (!apiKey) throw new ZoteroError("local-off", ERROR_TEXT["local-off"]);
		}
		if (!apiKey) throw new ZoteroError("not-running", ERROR_TEXT["not-running"]);
		return web();
	}
	return web();
}

export async function resolveUserId(apiKey: string, http: HttpFn = obsidianHttp): Promise<string> {
	const client = new ZoteroClient("web", "", apiKey, http);
	const info = await client.getJson<{ userID?: number }>(`/keys/${encodeURIComponent(apiKey)}`);
	if (!info.userID) throw new ZoteroError("key-rejected", ERROR_TEXT["key-rejected"]);
	return String(info.userID);
}

export function maskKey(key: string): string {
	if (!key) return "(none)";
	return key.length <= 4 ? "••••" : `${"•".repeat(Math.max(4, key.length - 4))}${key.slice(-4)}`;
}

/* ================================================================== */
/* Data adapter: Zotero JSON → template data                           */
/* ================================================================== */

export interface Citekey {
	value: string;
	source: "native" | "extra" | "item-key";
}

/** Version-agnostic citekey: native field, then Extra, then the item key. */
export function resolveCitekey(data: Record<string, unknown>, key: string): Citekey {
	const native = typeof data.citationKey === "string" ? data.citationKey.trim() : "";
	if (native) return { value: native, source: "native" };
	const extra = typeof data.extra === "string" ? data.extra : "";
	const m = /^[ \t]*Citation Key:[ \t]*(\S+)/im.exec(extra);
	if (m && m[1]) return { value: m[1], source: "extra" };
	return { value: key, source: "item-key" };
}

export function normalizeDoi(raw: unknown): string {
	if (typeof raw !== "string") return "";
	return raw
		.trim()
		.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
		.replace(/^doi:\s*/i, "")
		.trim()
		.toLowerCase();
}

function doiOf(data: Record<string, unknown>): string {
	const direct = normalizeDoi(data.DOI);
	if (direct) return direct;
	const m = /^[ \t]*DOI:[ \t]*(\S+)/im.exec(typeof data.extra === "string" ? data.extra : "");
	return m ? normalizeDoi(m[1]) : "";
}

const COLOR_NAMES = ["Red", "Orange", "Yellow", "Green", "Cyan", "Blue", "Purple", "Magenta", "Gray", "Black", "White"] as const;

/** Maps an annotation colour to Zotero Integration's colour names, by hue. */
export function colorCategory(hex: unknown): string {
	if (typeof hex !== "string") return "";
	const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
	if (!m || !m[1]) return "";
	let h = m[1];
	if (h.length === 3) h = h.split("").map((c) => c + c).join("");
	const r = parseInt(h.slice(0, 2), 16) / 255;
	const g = parseInt(h.slice(2, 4), 16) / 255;
	const b = parseInt(h.slice(4, 6), 16) / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	const d = max - min;
	const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
	if (l >= 0.93) return "White";
	if (l <= 0.12) return "Black";
	if (s < 0.15) return "Gray";
	let hue = 0;
	if (max === r) hue = 60 * (((g - b) / d) % 6);
	else if (max === g) hue = 60 * ((b - r) / d + 2);
	else hue = 60 * ((r - g) / d + 4);
	if (hue < 0) hue += 360;
	const name =
		hue < 15 || hue >= 345 ? "Red" : hue < 45 ? "Orange" : hue < 70 ? "Yellow" : hue < 165 ? "Green" : hue < 195 ? "Cyan" : hue < 250 ? "Blue" : hue < 285 ? "Purple" : "Magenta";
	return COLOR_NAMES.includes(name) ? name : "";
}

const LIGATURES: Record<string, string> = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };

/** Optional cleanup: rejoins words hyphenated across line breaks and replaces ligatures. */
export function cleanText(text: string): string {
	return text
		.replace(/[ﬀ-ﬆ]/g, (c) => LIGATURES[c] ?? c)
		.replace(/(\p{L})-[ \t]*\r?\n[ \t]*(\p{Ll})/gu, "$1$2")
		.replace(/(\p{L})- (\p{Ll})/gu, "$1$2");
}

function str(v: unknown): string {
	return typeof v === "string" ? v : v === undefined || v === null ? "" : String(v);
}

interface ZTag {
	tag: string;
	type?: number;
}

function tagsOf(data: Record<string, unknown>): ZTag[] {
	return Array.isArray(data.tags) ? (data.tags as ZTag[]).filter((t) => t && typeof t.tag === "string") : [];
}

export function hashTags(tags: ZTag[]): string {
	return tags.map((t) => "#" + t.tag.trim().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_/-]/gu, "")).filter((t) => t.length > 1).join(" ");
}

function libraryPath(lib: Library): string {
	return lib.type === "user" ? "library" : `groups/${lib.id}`;
}

export function desktopUri(lib: Library, key: string): string {
	return `zotero://select/${libraryPath(lib)}/items/${key}`;
}

export function webUri(lib: Library, key: string, webUserId: string, item?: ZItem): string {
	const alt = item?.links?.alternate?.href;
	if (alt && alt.startsWith("https://www.zotero.org/")) return alt;
	if (lib.type === "group") return `https://www.zotero.org/groups/${lib.id}/items/${key}`;
	const id = webUserId || (item?.library?.id ? String(item.library.id) : "");
	return id && id !== "0" ? `https://www.zotero.org/users/${id}/items/${key}` : "";
}

export interface AdapterInput {
	lib: Library;
	item: ZItem;
	children: ZItem[];
	annotations: Map<string, ZItem[]>;
	collections: Map<string, string>;
	webUserId: string;
	importDate: Moment;
	lastImportDate: Moment | null;
	isFirstImport: boolean;
	textCleanup: boolean;
	htmlToMd: (html: string) => string;
}

const READER_TYPES = ["application/pdf", "application/epub+zip", "text/html"];

/**
 * Zotero's local API leaves out empty fields; the web API sends them as "". These common
 * fields are filled with "" so templates behave the same with either source.
 */
const COMMON_FIELDS = [
	"title", "abstractNote", "date", "url", "accessDate", "DOI", "ISSN", "ISBN", "extra", "language", "shortTitle",
	"publicationTitle", "proceedingsTitle", "bookTitle", "journalAbbreviation", "conferenceName", "volume", "issue", "pages",
	"numPages", "series", "seriesTitle", "edition", "publisher", "place", "institution", "university", "repository",
	"archiveID", "reportNumber", "reportType", "thesisType", "websiteTitle", "libraryCatalog", "callNumber", "rights", "archive", "archiveLocation", "citationKey",
];

/** Builds template data with Zotero Integration's variable names. */
export function buildTemplateData(input: AdapterInput): Record<string, unknown> {
	const { lib, item, webUserId } = input;
	const data = item.data;
	const key = item.key;
	const citekey = resolveCitekey(data, key);
	const creators = (Array.isArray(data.creators) ? data.creators : []) as { firstName?: string; lastName?: string; name?: string; creatorType?: string }[];
	const authorList = creators.filter((c) => c.creatorType === "author");
	const names = (authorList.length ? authorList : creators).map((c) => (c.name ? c.name : [c.firstName, c.lastName].filter(Boolean).join(" ")));
	const tags = tagsOf(data);
	const dateStr = str(data.date);
	const parsed = item.meta?.parsedDate ?? "";
	const yearMatch = /\d{4}/.exec(parsed || dateStr);
	const year = yearMatch ? yearMatch[0] : "";
	const clean = (t: string) => (input.textCleanup ? cleanText(t) : t);

	const notes = input.children
		.filter((c) => c.data.itemType === "note")
		.map((c) => ({ key: c.key, note: str(c.data.note), tags: tagsOf(c.data), dateAdded: str(c.data.dateAdded), dateModified: str(c.data.dateModified) }));
	const attachmentItems = input.children.filter((c) => c.data.itemType === "attachment");
	const attachments = attachmentItems.map((c) => {
		const href = c.links?.enclosure?.href ?? "";
		const path = href.startsWith("file://") ? safeDecode(href.replace(/^file:\/\//, "")) : str(c.data.path);
		return {
			itemKey: c.key,
			title: str(c.data.title),
			filename: str(c.data.filename),
			contentType: str(c.data.contentType),
			linkMode: str(c.data.linkMode),
			path,
			url: str(c.data.url),
			desktopURI: `zotero://open-pdf/${libraryPath(lib)}/items/${c.key}`,
		};
	});
	const pdf = attachments.find((a) => a.contentType === "application/pdf");

	const itemWeb = webUri(lib, key, webUserId, item);
	const annotations: Record<string, unknown>[] = [];
	attachmentItems.forEach((att, attIndex) => {
		if (!READER_TYPES.includes(str(att.data.contentType))) return;
		const list = (input.annotations.get(att.key) ?? []).filter((a) => a.data.itemType === "annotation");
		const attachment = attachments[attIndex];
		for (const a of list) {
			const d = a.data;
			let pageIndex: number | null = null;
			try {
				const pos = JSON.parse(str(d.annotationPosition) || "{}") as { pageIndex?: number };
				if (typeof pos.pageIndex === "number") pageIndex = pos.pageIndex;
			} catch {
				pageIndex = null;
			}
			const page = pageIndex === null ? null : pageIndex + 1;
			const aTags = tagsOf(d);
			const pageParam = page === null ? "" : `page=${page}&`;
			annotations.push({
				key: a.key,
				type: str(d.annotationType),
				annotatedText: clean(str(d.annotationText)),
				comment: clean(str(d.annotationComment)),
				color: str(d.annotationColor),
				colorCategory: colorCategory(d.annotationColor),
				page,
				pageLabel: str(d.annotationPageLabel) || (page === null ? "" : String(page)),
				date: moment(str(d.dateAdded)),
				dateModified: moment(str(d.dateModified)),
				tags: aTags,
				hashTags: hashTags(aTags),
				desktopURI: `zotero://open-pdf/${libraryPath(lib)}/items/${att.key}?${pageParam}annotation=${a.key}`,
				webURI: itemWeb ? `${itemWeb}/attachment/${att.key}/reader` : "",
				attachment: { itemKey: att.key, title: attachment?.title ?? "", path: attachment?.path ?? "" },
				_sort: `${String(attIndex).padStart(4, "0")}|${str(d.annotationSortIndex)}`,
			});
		}
	});
	annotations.sort((x, y) => (str(x._sort) < str(y._sort) ? -1 : str(x._sort) > str(y._sort) ? 1 : 0));
	annotations.forEach((a) => delete a._sort);

	const collectionNames = (Array.isArray(data.collections) ? (data.collections as string[]) : []).map((k) => input.collections.get(k) ?? k);
	const markdownNotes = notes
		.map((n) => input.htmlToMd(n.note).trim())
		.filter(Boolean)
		.join("\n\n");
	const lastImport = input.lastImportDate ?? moment(0);
	const desktop = desktopUri(lib, key);

	const filled: Record<string, unknown> = {};
	for (const field of COMMON_FIELDS) filled[field] = "";
	return {
		...filled,
		...data,
		key,
		itemKey: key,
		libraryID: libraryTag(lib),
		itemType: data.itemType,
		title: str(data.title),
		citekey: citekey.value,
		citekeySource: citekey.source,
		creators,
		authors: names.join(", "),
		date: dateStr,
		year,
		abstractNote: str(data.abstractNote),
		DOI: str(data.DOI),
		doi: doiOf(data),
		tags,
		hashTags: hashTags(tags),
		collections: collectionNames,
		notes,
		markdownNotes,
		attachments,
		annotations,
		bibliography: item.bib ? input.htmlToMd(item.bib).trim() : "",
		desktopURI: desktop,
		webURI: itemWeb,
		pdfZoteroLink: pdf ? `[${pdf.title || "PDF"}](${pdf.desktopURI})` : "",
		importDate: input.importDate,
		lastImportDate: lastImport,
		lastExportDate: lastImport,
		isFirstImport: input.isFirstImport,
	};
}

function safeDecode(s: string): string {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}

export function identityOf(lib: Library, item: ZItem, webUserId: string): Identity {
	return {
		"zotero-key": item.key,
		"zotero-library": libraryTag(lib),
		citekey: resolveCitekey(item.data, item.key).value,
		doi: doiOf(item.data),
		"zotero-uri": desktopUri(lib, item.key),
		"zotero-web": webUri(lib, item.key, webUserId, item),
	};
}

/** Fetches everything one item's template needs, from one source. */
export async function fetchItemBundle(client: ZoteroClient, lib: Library, key: string, style: string, locale: string, collections: Map<string, string>): Promise<{ item: ZItem; children: ZItem[]; annotations: Map<string, ZItem[]>; collections: Map<string, string> }> {
	const item = await client.item(lib, key, style || undefined, locale);
	const children = await client.children(lib, key);
	const annotations = new Map<string, ZItem[]>();
	await Promise.all(
		children
			.filter((c) => c.data.itemType === "attachment" && READER_TYPES.includes(str(c.data.contentType)))
			.map(async (att) => annotations.set(att.key, await client.annotations(lib, att.key))),
	);
	return { item, children, annotations, collections };
}

/* ================================================================== */
/* Default note template                                               */
/* ================================================================== */

export const DEFAULT_TEMPLATE_PATH = "(built-in default template)";

export const DEFAULT_TEMPLATE = `---
title: {{ title | dump }}
authors: {{ authors | dump }}
year: {{ year | dump }}
itemType: {{ itemType | dump }}
tags: {{ tags | map(attribute="tag") | map("replace", " ", "-") | list | dump }}
---
# {{ title }}

{{ authors }}{% if year %} ({{ year }}){% endif %}{% if publicationTitle %}. *{{ publicationTitle }}*{% endif %}

[Open in Zotero]({{ desktopURI }}){% if webURI %} · [zotero.org]({{ webURI }}){% endif %}{% if pdfZoteroLink %} · {{ pdfZoteroLink }}{% endif %}
{% if abstractNote %}
## Abstract

{{ abstractNote }}
{% endif %}
## Method
{% persist "method" %}

{% endpersist %}

## Data
{% persist "data" %}

{% endpersist %}

## Findings
{% persist "findings" %}

{% endpersist %}

## Gaps
{% persist "gaps" %}

{% endpersist %}
{% if markdownNotes %}
## Zotero notes

{{ markdownNotes }}
{% endif %}
## Annotations
{% for a in annotations %}
{%- if a.type == "image" or a.type == "ink" %}
- [{{ a.type | capitalize }} annotation, p. {{ a.pageLabel }}]({{ a.desktopURI }}){% if a.webURI %} ([web]({{ a.webURI }})){% endif %}{% if a.comment %}: {{ a.comment | replace("\\n", " ") }}{% endif %}
{%- elif a.type == "note" or a.type == "text" %}
- {{ a.comment | replace("\\n", " ") }} ([p. {{ a.pageLabel }}]({{ a.desktopURI }}))
{%- else %}
- {{ a.annotatedText | replace("\\n", " ") }} ([p. {{ a.pageLabel }}]({{ a.desktopURI }})){% if a.comment %}
	- {{ a.comment | replace("\\n", " ") }}{% endif %}
{%- endif %}
{%- else %}
No annotations yet.
{%- endfor %}
`;

/* ================================================================== */
/* Settings                                                            */
/* ================================================================== */

export interface ImportFormat {
	name: string;
	outputPath: string;
	templatePath: string;
	cslStyle: string;
}

export type CiteKind = "pandoc" | "formatted" | "link";

export interface CiteFormat {
	name: string;
	kind: CiteKind;
	cslStyle: string;
}

interface ZoteroRelaySettings {
	connection: ConnectionMode;
	webApiKey: string;
	webUserId: string;
	importFormats: ImportFormat[];
	citeFormats: CiteFormat[];
	backupFolder: string;
	textCleanup: boolean;
	openAfterImport: boolean;
	createNoteForLink: boolean;
	bibliographyStyle: string;
	locale: string;
	formatWithWeb: boolean;
}

export const DEFAULT_FORMAT: ImportFormat = { name: "Literature note", outputPath: "Literature/{{citekey}}.md", templatePath: "", cslStyle: "" };

const DEFAULT_SETTINGS: ZoteroRelaySettings = {
	connection: "auto",
	webApiKey: "",
	webUserId: "",
	importFormats: [{ ...DEFAULT_FORMAT }],
	citeFormats: [
		{ name: "Pandoc citation", kind: "pandoc", cslStyle: "" },
		{ name: "Formatted citation", kind: "formatted", cslStyle: "apa" },
		{ name: "Link to the note", kind: "link", cslStyle: "" },
	],
	backupFolder: ".zotero-relay/backups",
	textCleanup: false,
	openAfterImport: true,
	createNoteForLink: true,
	bibliographyStyle: "apa",
	locale: "en-US",
	formatWithWeb: false,
};

const BACKUPS_PER_NOTE = 5;

/** Persist block that holds the text of a note that had never been imported. */
const PREVIOUS_BLOCK = "previous note text";

/* ================================================================== */
/* Finding the note for an item                                        */
/* ================================================================== */

const SELECT_LINK = /zotero:\/\/select\/(?:(library|groups\/(\d+))\/items\/([A-Z0-9]{8})|items\/(?:(\d+)_([A-Z0-9]{8})|@([^\s)\]>"'`|]+)))/g;

export interface SelectLink {
	library: string;
	key: string;
	citekey: string;
}

/** Every zotero://select link in a note, as library + key or as a citekey. */
export function selectLinks(content: string): SelectLink[] {
	const out: SelectLink[] = [];
	SELECT_LINK.lastIndex = 0;
	for (let m = SELECT_LINK.exec(content); m; m = SELECT_LINK.exec(content)) {
		if (m[3]) out.push({ library: m[1] === "library" ? "user" : `group:${m[2] ?? ""}`, key: m[3], citekey: "" });
		else if (m[5]) {
			if (m[4] === "1") out.push({ library: "user", key: m[5], citekey: "" });
		} else if (m[6]) out.push({ library: "", key: "", citekey: safeDecode(m[6]) });
	}
	return out;
}

function fmString(fm: Record<string, unknown> | undefined, key: string): string {
	const v = fm?.[key];
	return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

export type FindResult = { file: TFile; via: string } | { ambiguous: TFile[]; via: string } | null;

/** Indexes the vault's notes by Zotero identity, citekey, file name and zotero://select links. */
class NoteIndex {
	private byIdentity = new Map<string, TFile[]>();
	private byCitekey = new Map<string, TFile[]>();
	private byBasename = new Map<string, TFile[]>();
	private identified = new Map<string, string>();
	private links: Map<string, TFile[]> | null = null;
	files: TFile[];

	constructor(
		private app: App,
		excludeFolder: string,
	) {
		const exclude = normalizePath(excludeFolder || "") + "/";
		this.files = app.vault.getMarkdownFiles().filter((f) => !(exclude !== "/" && f.path.startsWith(exclude)));
		for (const file of this.files) {
			const fm = app.metadataCache.getFileCache(file)?.frontmatter;
			const key = fmString(fm, "zotero-key");
			const lib = fmString(fm, "zotero-library");
			if (key && lib) {
				push(this.byIdentity, `${lib}|${key}`, file);
				this.identified.set(file.path, `${lib}|${key}`);
			}
			const citekey = fmString(fm, "citekey");
			if (citekey) push(this.byCitekey, citekey, file);
			push(this.byBasename, file.basename, file);
		}
	}

	identityOf(file: TFile): string | undefined {
		return this.identified.get(file.path);
	}

	/** The Zotero identity of the one note whose citekey property is exactly this, if there is one. */
	identityForCitekey(citekey: string): string | undefined {
		const ids = new Set((this.byCitekey.get(citekey) ?? []).map((f) => this.identified.get(f.path)).filter((id): id is string => !!id));
		return ids.size === 1 ? [...ids][0] : undefined;
	}

	identifiedNotes(): { file: TFile; lib: string; key: string }[] {
		const out: { file: TFile; lib: string; key: string }[] = [];
		for (const file of this.files) {
			const id = this.identified.get(file.path);
			if (!id) continue;
			const [lib, key] = id.split("|");
			if (lib && key) out.push({ file, lib, key });
		}
		return out;
	}

	async linkIndex(): Promise<Map<string, TFile[]>> {
		if (this.links) return this.links;
		const links = new Map<string, TFile[]>();
		for (const file of this.files) {
			const text = await this.app.vault.cachedRead(file);
			if (!text.includes("zotero://select")) continue;
			const seen = new Set<string>();
			for (const l of selectLinks(text)) {
				const k = l.key ? `${l.library}|${l.key}` : `@${l.citekey}`;
				if (seen.has(k)) continue;
				seen.add(k);
				push(links, k, file);
			}
		}
		this.links = links;
		return links;
	}

	/** Finds the note for an item: identity, then a zotero://select link, then an exact citekey. */
	async find(lib: string, key: string, citekey: string): Promise<FindResult> {
		const own = (files: TFile[] | undefined) => (files ?? []).filter((f) => {
			const id = this.identified.get(f.path);
			return !id || id === `${lib}|${key}`;
		});
		const exact = this.byIdentity.get(`${lib}|${key}`) ?? [];
		if (exact.length === 1 && exact[0]) return { file: exact[0], via: "zotero-key" };
		if (exact.length > 1) return { ambiguous: exact, via: "zotero-key" };
		const links = await this.linkIndex();
		const linked = own([...(links.get(`${lib}|${key}`) ?? []), ...(citekey ? links.get(`@${citekey}`) ?? [] : [])]);
		const uniqueLinked = [...new Set(linked)];
		if (uniqueLinked.length === 1 && uniqueLinked[0]) return { file: uniqueLinked[0], via: "zotero://select link" };
		if (uniqueLinked.length > 1) return { ambiguous: uniqueLinked, via: "zotero://select link" };
		if (citekey) {
			const byKey = [...new Set(own([...(this.byCitekey.get(citekey) ?? []), ...(this.byBasename.get(citekey) ?? [])]))];
			if (byKey.length === 1 && byKey[0]) return { file: byKey[0], via: "citekey" };
			if (byKey.length > 1) return { ambiguous: byKey, via: "citekey" };
		}
		return null;
	}
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}

/* ================================================================== */
/* Import pipeline                                                     */
/* ================================================================== */

interface PlannedNote {
	title: string;
	lib: Library;
	key: string;
	file: TFile | null;
	path: string;
	old: string | null;
	content: string;
	stats: ComposeStats & { annotations: number; annotationsAdded: number };
	collision: string;
	unchanged: boolean;
}

export type ResultStatus = "created" | "updated" | "unchanged" | "skipped" | "failed" | "cancelled";

export interface ItemResult {
	title: string;
	status: ResultStatus;
	path?: string;
	message?: string;
	annotations?: number;
	blocksKept?: number;
}

class VaultTemplateSource implements TemplateSource {
	constructor(private app: App) {}
	async read(path: string): Promise<string | null> {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		return file instanceof TFile ? this.app.vault.cachedRead(file) : null;
	}
}

/** Shows progress in a notice with a Cancel button. */
class Progress {
	cancelled = false;
	private notice: Notice;
	private textEl: HTMLElement;
	constructor(text: string) {
		const frag = createFragment();
		this.textEl = frag.createSpan({ text });
		frag.createEl("br");
		const cancel = frag.createEl("a", { text: "Cancel", href: "#" });
		cancel.addEventListener("click", (e) => {
			e.preventDefault();
			this.cancelled = true;
			this.textEl.setText("Cancelling…");
		});
		this.notice = new Notice(frag, 0);
	}
	set(text: string): void {
		if (!this.cancelled) this.textEl.setText(text);
	}
	done(): void {
		this.notice.hide();
	}
}

async function pool<T, R>(items: T[], size: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i] as T, i);
		}
	};
	await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
	return results;
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function summarize(results: ItemResult[]): string {
	const written = results.filter((r) => r.status === "created" || r.status === "updated");
	const annotations = written.reduce((n, r) => n + (r.annotations ?? 0), 0);
	const kept = written.reduce((n, r) => n + (r.blocksKept ?? 0), 0);
	const parts = [`Imported ${plural(written.length, "note")}`, plural(annotations, "annotation"), `${plural(kept, "persist block")} kept`];
	const unchanged = results.filter((r) => r.status === "unchanged").length;
	const problems = results.filter((r) => r.status === "skipped" || r.status === "failed").length;
	if (unchanged) parts.push(`${unchanged} unchanged`);
	if (problems) parts.push(`${problems} need attention`);
	return parts.join(" · ");
}

export default class ZoteroRelayPlugin extends Plugin {
	settings: ZoteroRelaySettings = structuredClone(DEFAULT_SETTINGS);
	private groupsCache: Library[] | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addRibbonIcon("book-down", "Import from Zotero", () => new SearchModal(this.app, this, { mode: "import" }).open());

		this.addCommand({
			id: "import",
			name: "Import from Zotero",
			callback: () => new SearchModal(this.app, this, { mode: "import" }).open(),
		});
		this.addCommand({
			id: "update-current-note",
			name: "Update this note from Zotero",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") return false;
				if (!checking) void this.updateNote(file);
				return true;
			},
		});
		this.addCommand({
			id: "update-all",
			name: "Update all Zotero notes",
			callback: () => void this.updateAll(),
		});
		this.addCommand({
			id: "insert-citation",
			name: "Insert citation",
			editorCallback: (editor) => this.insertCitation(editor),
		});
		this.addCommand({
			id: "insert-bibliography",
			name: "Insert bibliography",
			editorCallback: (editor) => void this.insertBibliography(editor),
		});
		this.addCommand({
			id: "migrate",
			name: "Migrate from Zotero Integration",
			callback: () => void this.startMigration(),
		});
		this.addCommand({
			id: "template-doctor",
			name: "Check templates (Template Doctor)",
			callback: () => void this.runDoctor(),
		});
		this.addCommand({
			id: "show-template-data",
			name: "Show template data",
			callback: () =>
				new SearchModal(this.app, this, {
					mode: "pick",
					multi: false,
					onPick: (picked, client) => {
						const first = picked[0];
						if (first) new TemplateDataModal(this.app, this, client, first.lib, first.item.key).open();
					},
				}).open(),
		});
		this.addCommand({
			id: "diagnostics",
			name: "Check the Zotero connection",
			callback: () => new DiagnosticsModal(this.app, this).open(),
		});

		this.addSettingTab(new ZoteroRelaySettingTab(this.app, this));
	}

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<ZoteroRelaySettings> | null;
		this.settings = { ...structuredClone(DEFAULT_SETTINGS), ...(stored ?? {}) };
		if (!Array.isArray(this.settings.importFormats) || !this.settings.importFormats.length) this.settings.importFormats = [{ ...DEFAULT_FORMAT }];
		if (!Array.isArray(this.settings.citeFormats)) this.settings.citeFormats = structuredClone(DEFAULT_SETTINGS.citeFormats);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** Connects for one operation, following the connection mode. */
	async tryConnect(): Promise<ConnectionResult | { error: string }> {
		try {
			const result = await connect(this.settings.connection, this.settings.webApiKey.trim(), this.settings.webUserId, Platform.isMobile, obsidianHttp, () => {
				if (this.settings.webApiKey.trim()) new Notice(`${ERROR_TEXT["local-off"]} Using zotero.org for now.`, 10000);
			});
			if (result.client.kind === "web" && result.client.userId !== this.settings.webUserId) {
				this.settings.webUserId = result.client.userId;
				await this.saveSettings();
			}
			return result;
		} catch (e) {
			return { error: errorMessage(e) };
		}
	}

	/** Connects and shows a notice when that fails. */
	async connect(): Promise<ConnectionResult | null> {
		const result = await this.tryConnect();
		if ("error" in result) {
			new Notice(result.error, 12000);
			return null;
		}
		return result;
	}

	async groups(client: ZoteroClient): Promise<Library[]> {
		if (this.groupsCache) return this.groupsCache;
		try {
			this.groupsCache = await client.groups();
		} catch {
			this.groupsCache = [];
		}
		return this.groupsCache;
	}

	formatByName(name: string): ImportFormat {
		return this.settings.importFormats.find((f) => f.name === name) ?? this.settings.importFormats[0] ?? DEFAULT_FORMAT;
	}

	private async loadTemplate(engine: TemplateEngine, format: ImportFormat): Promise<CompiledTemplate> {
		const path = format.templatePath.trim();
		if (!path) return engine.load(DEFAULT_TEMPLATE_PATH, DEFAULT_TEMPLATE);
		const withExt = /\.[A-Za-z0-9]+$/.test(path) ? path : `${path}.md`;
		return engine.load(normalizePath(withExt));
	}

	/** Renders one item in memory. Nothing is written here. */
	private async planItem(
		client: ZoteroClient,
		lib: Library,
		key: string,
		format: ImportFormat,
		index: NoteIndex,
		engine: TemplateEngine,
		tpl: CompiledTemplate,
		collections: Map<string, string>,
		forcedFile: TFile | null,
		claimedPaths: Set<string>,
	): Promise<PlannedNote | ItemResult> {
		let title = key;
		try {
			const bundle = await fetchItemBundle(client, lib, key, format.cslStyle.trim(), this.settings.locale, collections);
			title = str(bundle.item.data.title) || key;
			const citekey = resolveCitekey(bundle.item.data, key);
			let file = forcedFile;
			if (!file) {
				const found = await index.find(libraryTag(lib), key, citekey.source === "item-key" ? "" : citekey.value);
				if (found && "ambiguous" in found) {
					return { title, status: "skipped", message: `Several notes match by ${found.via}: ${found.ambiguous.map((f) => f.path).join(", ")}. Add zotero-key and zotero-library to the right one, or run the migration review.` };
				}
				file = found ? found.file : null;
			}
			let old: string | null = null;
			let blocks = new Map<string, string>();
			let lastImport: Moment | null = null;
			if (file) {
				old = await this.app.vault.read(file);
				try {
					blocks = parsePersistBlocks(old);
					lastImport = parseImportFooter(old);
					// A note that was never imported (no import date, no persist blocks) is all the user's
					// own writing: keep its whole body as a persist block so nothing is lost.
					const body = splitFrontmatter(old).body.trim();
					if (!blocks.size && !lastImport && body) blocks = new Map([[PREVIOUS_BLOCK, `\n${body}\n`]]);
				} catch (e) {
					if (e instanceof AmbiguousNoteError) {
						return { title, status: "skipped", path: file.path, message: `Not updated, so nothing is lost: ${e.message} (line ${e.line}).` };
					}
					throw e;
				}
			}
			const importDate = moment();
			const data = buildTemplateData({
				lib,
				item: bundle.item,
				children: bundle.children,
				annotations: bundle.annotations,
				collections,
				webUserId: client.kind === "web" ? client.userId : this.settings.webUserId,
				importDate,
				lastImportDate: lastImport,
				isFirstImport: old === null,
				textCleanup: this.settings.textCleanup,
				htmlToMd: (html) => htmlToMarkdown(html),
			});
			const persist: PersistState = { existing: blocks, used: new Set() };
			const rendered = engine.render(tpl, data, persist);
			let path = file ? file.path : "";
			let collision = "";
			if (!file) {
				const outTpl = TemplateEngine.parse(format.outputPath || DEFAULT_FORMAT.outputPath, `${format.name} output path`);
				const wanted = cleanNotePath(engine.render(outTpl, data).trim());
				if (!wanted) return { title, status: "failed", message: `The output path "${format.outputPath}" rendered to an empty file name.` };
				path = wanted;
				for (let n = 2; this.app.vault.getAbstractFileByPath(path) || claimedPaths.has(path.toLowerCase()); n++) path = withNumericSuffix(wanted, n);
				if (path !== wanted) collision = `${wanted} already exists, so the note was named ${path}`;
				claimedPaths.add(path.toLowerCase());
			}
			const identity = { ...identityOf(lib, bundle.item, client.kind === "web" ? client.userId : this.settings.webUserId), "zotero-format": format.name };
			const { content, stats } = composeNote(rendered, old, blocks, persist.used, identity, importDate);
			const annotations = (data.annotations as { key: string }[]) ?? [];
			const annotationsAdded = old === null ? annotations.length : annotations.filter((a) => !old.includes(a.key)).length;
			const unchanged = old !== null && stripImportFooters(old) === stripImportFooters(content);
			return { title, lib, key, file, path, old, content, stats: { ...stats, annotations: annotations.length, annotationsAdded }, collision, unchanged };
		} catch (e) {
			if (e instanceof CancelledError) return { title, status: "cancelled" };
			if (e instanceof TemplateError) return { title, status: "failed", message: `Template error, nothing written: ${e.describe()}${e.construct ? ` (${e.construct})` : ""}` };
			return { title, status: "failed", message: errorMessage(e) };
		}
	}

	private async backup(file: TFile, content: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const root = normalizePath(this.settings.backupFolder.trim() || DEFAULT_SETTINGS.backupFolder);
		const folder = `${root}/${file.path.replace(/\.md$/i, "").replace(/[/\\]/g, "__")}`;
		for (const dir of [root, folder]) if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
		await adapter.write(`${folder}/${moment().format("YYYYMMDD-HHmmss-SSS")}.md`, content);
		const listing = await adapter.list(folder);
		const old = listing.files.filter((f) => f.endsWith(".md")).sort();
		for (const f of old.slice(0, Math.max(0, old.length - BACKUPS_PER_NOTE))) await adapter.remove(f);
	}

	private async ensureFolder(path: string): Promise<void> {
		const parts = path.split("/").slice(0, -1);
		let cur = "";
		for (const part of parts) {
			cur = cur ? `${cur}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(cur)) await this.app.vault.createFolder(cur);
		}
	}

	private async writePlanned(p: PlannedNote): Promise<ItemResult> {
		const base = { title: p.title, path: p.path, annotations: p.stats.annotationsAdded, blocksKept: p.stats.blocksKept };
		try {
			if (p.unchanged && p.file && p.old !== null) {
				// Nothing but the import date changes, so there's nothing to back up or confirm.
				const old = p.old;
				await this.app.vault.process(p.file, (data) => {
					if (data !== old) throw new Error("The note changed while it was being imported, so it was left as it is. Try again.");
					return p.content;
				});
				return { ...base, status: "unchanged", annotations: 0, blocksKept: 0, message: "Already up to date; import date updated." };
			}
			if (p.file && p.old !== null) {
				const old = p.old;
				await this.backup(p.file, old);
				await this.app.vault.process(p.file, (data) => {
					if (data !== old) throw new Error("The note changed while it was being imported, so it was left as it is. Try again.");
					return p.content;
				});
				const notes = [p.stats.orphanBlocks.length ? `Kept ${plural(p.stats.orphanBlocks.length, "persist block")} the template no longer has (${p.stats.orphanBlocks.join(", ")}) at the end of the note.` : ""];
				return { ...base, status: "updated", message: notes.filter(Boolean).join(" ") || undefined };
			}
			await this.ensureFolder(p.path);
			await this.app.vault.create(p.path, p.content);
			return { ...base, status: "created", message: p.collision || undefined };
		} catch (e) {
			return { ...base, status: "failed", message: `Nothing was written: ${errorMessage(e)}` };
		}
	}

	/**
	 * Imports or updates items: renders every note in memory, confirms updates, then writes.
	 * `forced` maps item keys to the note that must receive them (update this note / update all).
	 */
	async run(client: ZoteroClient, lib: Library, keys: string[], format: ImportFormat, forced: Map<string, TFile> = new Map(), sourceNote = ""): Promise<ItemResult[]> {
		const progress = new Progress(`Zotero Relay: preparing ${plural(keys.length, "item")}…`);
		const results: ItemResult[] = [];
		let planned: PlannedNote[] = [];
		try {
			const engine = new TemplateEngine(new VaultTemplateSource(this.app));
			let tpl: CompiledTemplate;
			try {
				tpl = await this.loadTemplate(engine, format);
			} catch (e) {
				progress.done();
				const msg = e instanceof TemplateError ? `${e.describe()}${e.construct ? ` (${e.construct})` : ""}` : errorMessage(e);
				new Notice(`Zotero Relay: the template for “${format.name}” has a problem, so nothing was imported. ${msg}`, 15000);
				return [];
			}
			const index = new NoteIndex(this.app, this.settings.backupFolder);
			let collections = new Map<string, string>();
			try {
				collections = await client.collections(lib);
			} catch (e) {
				if (e instanceof ZoteroError && e.kind !== "http" && e.kind !== "not-found") throw e;
			}
			const claimed = new Set<string>();
			let done = 0;
			const plans = await pool(keys, 4, async (key) => {
				if (progress.cancelled) return { title: key, status: "cancelled" as const };
				const r = await this.planItem(client, lib, key, format, index, engine, tpl, collections, forced.get(key) ?? null, claimed);
				done++;
				progress.set(`Zotero Relay: prepared ${done} of ${keys.length}${sourceNote ? ` · ${sourceNote}` : ""}`);
				return r;
			});
			for (const p of plans) {
				if ("content" in p) planned.push(p);
				else results.push(p);
			}
		} catch (e) {
			progress.done();
			new Notice(errorMessage(e), 12000);
			return [];
		}
		progress.done();
		if (planned.some((p) => p.file && !p.unchanged)) {
			const ok = await this.confirmUpdates(planned, results);
			if (!ok) {
				planned.forEach((p) => results.push({ title: p.title, status: "cancelled", path: p.path, message: "Not written: you cancelled the update." }));
				planned = [];
			}
		}
		for (const p of planned) results.push(await this.writePlanned(p));
		return results;
	}

	/** Asks before overwriting existing notes. */
	confirmUpdates(planned: PlannedNote[], problems: ItemResult[]): Promise<boolean> {
		return new ConfirmModal(this.app, planned, problems).ask();
	}

	showResults(results: ItemResult[], openSingle = true): void {
		if (!results.length) return;
		const written = results.filter((r) => r.status === "created" || r.status === "updated" || r.status === "unchanged");
		const summary = summarize(results);
		const issues = results.some((r) => r.status === "failed" || r.status === "skipped" || r.message);
		if (results.length === 1 && !issues) new Notice(`Zotero Relay: ${summary}`);
		else new ResultsModal(this.app, summary, results).open();
		const only = written[0];
		if (openSingle && results.length === 1 && only?.path && this.settings.openAfterImport) {
			const file = this.app.vault.getAbstractFileByPath(only.path);
			if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
		}
	}

	async importItems(client: ZoteroClient, picked: { lib: Library; item: ZItem }[], format: ImportFormat): Promise<void> {
		const byLib = new Map<string, { lib: Library; keys: string[] }>();
		for (const p of picked) {
			const tag = libraryTag(p.lib);
			const entry = byLib.get(tag) ?? { lib: p.lib, keys: [] };
			entry.keys.push(p.item.key);
			byLib.set(tag, entry);
		}
		const results: ItemResult[] = [];
		for (const { lib, keys } of byLib.values()) results.push(...(await this.run(client, lib, keys, format)));
		this.showResults(results);
	}

	/** Finds the item for a note: identity, then a zotero://select link, then its citekey. */
	async updateNote(file: TFile): Promise<void> {
		const conn = await this.connect();
		if (!conn) return;
		const { client } = conn;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const content = await this.app.vault.read(file);
		try {
			parsePersistBlocks(content);
			parseImportFooter(content);
		} catch (e) {
			if (e instanceof AmbiguousNoteError) {
				new Notice(`Zotero Relay left “${file.basename}” untouched: ${e.message} (line ${e.line}).`, 15000);
				return;
			}
			throw e;
		}
		const format = this.formatByName(fmString(fm, "zotero-format") || "");
		const run = async (lib: Library, key: string) => {
			const results = await this.run(client, lib, [key], format, new Map([[key, file]]));
			this.showResults(results, false);
		};
		const key = fmString(fm, "zotero-key");
		const lib = libraryFromTag(fmString(fm, "zotero-library"));
		if (key && lib) return run(lib, key);
		const links = selectLinks(content);
		const distinct = [...new Set(links.filter((l) => l.key).map((l) => `${l.library}|${l.key}`))];
		if (distinct.length === 1 && distinct[0]) {
			const [tag, k] = distinct[0].split("|");
			const linkLib = libraryFromTag(tag ?? "");
			if (linkLib && k) return run(linkLib, k);
		}
		const citekey = fmString(fm, "citekey") || links.find((l) => l.citekey)?.citekey || "";
		if (citekey && distinct.length === 0) {
			try {
				const hits = (await client.searchEverything(USER_LIBRARY, citekey)).filter((i) => resolveCitekey(i.data, i.key).value === citekey);
				if (hits.length === 1 && hits[0]) return run(USER_LIBRARY, hits[0].key);
			} catch (e) {
				new Notice(errorMessage(e), 10000);
				return;
			}
		}
		const title = fmString(fm, "title") || file.basename;
		new Notice(distinct.length > 1 ? "This note links to several Zotero items. Pick the one it belongs to." : "Zotero Relay couldn't tell which item this note is for. Pick it from the list.", 8000);
		new SearchModal(this.app, this, {
			mode: "pick",
			multi: false,
			query: title,
			onPick: (picked) => {
				const first = picked[0];
				if (first) void run(first.lib, first.item.key);
			},
		}).open();
	}

	async updateAll(): Promise<void> {
		const index = new NoteIndex(this.app, this.settings.backupFolder);
		const notes = index.identifiedNotes();
		if (!notes.length) {
			new Notice("No notes have zotero-key and zotero-library yet. Import from Zotero first, or run the migration to link Zotero Integration notes.", 10000);
			return;
		}
		const conn = await this.connect();
		if (!conn) return;
		const byLib = new Map<string, { file: TFile; key: string }[]>();
		for (const n of notes) push(byLib, n.lib, { file: n.file, key: n.key });
		const results: ItemResult[] = [];
		for (const [tag, entries] of byLib) {
			const lib = libraryFromTag(tag);
			if (!lib) {
				entries.forEach((e) => results.push({ title: e.file.basename, status: "skipped", path: e.file.path, message: `Unknown zotero-library "${tag}".` }));
				continue;
			}
			const byFormat = new Map<string, { file: TFile; key: string }[]>();
			for (const e of entries) push(byFormat, fmString(this.app.metadataCache.getFileCache(e.file)?.frontmatter, "zotero-format"), e);
			for (const [formatName, list] of byFormat) {
				const forced = new Map(list.map((e) => [e.key, e.file]));
				results.push(...(await this.run(conn.client, lib, [...forced.keys()], this.formatByName(formatName), forced, conn.note ? "zotero.org" : "")));
			}
		}
		this.showResults(results, false);
	}

	/* ---------------- Citations and bibliography ---------------- */

	insertCitation(editor: Editor): void {
		const formats = this.settings.citeFormats;
		const go = (format: CiteFormat) =>
			new SearchModal(this.app, this, {
				mode: "pick",
				multi: true,
				onPick: (picked, client) => void this.citeWith(editor, format, picked, client),
			}).open();
		if (formats.length <= 1) go(formats[0] ?? { name: "Pandoc citation", kind: "pandoc", cslStyle: "" });
		else new ChoiceModal(this.app, formats, (f) => f.name, go).open();
	}

	private async citeWith(editor: Editor, format: CiteFormat, picked: { lib: Library; item: ZItem }[], client: ZoteroClient): Promise<void> {
		if (!picked.length) return;
		if (format.kind === "pandoc") {
			const keys = picked.map((p) => resolveCitekey(p.item.data, p.item.key));
			if (keys.some((k) => k.source === "item-key")) new Notice("Some items have no citekey, so their Zotero item key was used. Add a Citation Key in Zotero (or Better BibTeX) for Pandoc.", 10000);
			editor.replaceSelection(`[${keys.map((k) => `@${k.value}`).join("; ")}]`);
			return;
		}
		if (format.kind === "link") {
			const index = new NoteIndex(this.app, this.settings.backupFolder);
			const links: string[] = [];
			for (const p of picked) {
				const citekey = resolveCitekey(p.item.data, p.item.key);
				let found = await index.find(libraryTag(p.lib), p.item.key, citekey.source === "item-key" ? "" : citekey.value);
				if (!found && this.settings.createNoteForLink) {
					const results = await this.run(client, p.lib, [p.item.key], this.settings.importFormats[0] ?? DEFAULT_FORMAT);
					const made = results.find((r) => r.status === "created" && r.path);
					const file = made?.path ? this.app.vault.getAbstractFileByPath(made.path) : null;
					if (file instanceof TFile) found = { file, via: "created" };
					else if (results.length) this.showResults(results, false);
				}
				if (found && "file" in found) links.push(this.app.fileManager.generateMarkdownLink(found.file, this.app.workspace.getActiveFile()?.path ?? ""));
				else links.push(str(p.item.data.title));
			}
			editor.replaceSelection(links.join(", "));
			return;
		}
		const style = format.cslStyle || this.settings.bibliographyStyle;
		const formatted = await this.formatItems(client, picked, "citation", style);
		editor.replaceSelection(formatted.join("; "));
	}

	/** Formats with Zotero desktop, or zotero.org when allowed, or falls back to a plain line. */
	private async formatItems(client: ZoteroClient, picked: { lib: Library; item: ZItem }[], what: "bib" | "citation", style: string): Promise<string[]> {
		let formatter: ZoteroClient | null = client.kind === "local" ? client : null;
		if (!formatter && this.settings.formatWithWeb && this.settings.webApiKey) formatter = client;
		if (formatter) {
			try {
				const out: string[] = [];
				const byLib = new Map<string, { lib: Library; keys: string[] }>();
				for (const p of picked) {
					const e = byLib.get(libraryTag(p.lib)) ?? { lib: p.lib, keys: [] };
					e.keys.push(p.item.key);
					byLib.set(libraryTag(p.lib), e);
				}
				for (const { lib, keys } of byLib.values()) {
					const html = await formatter.formatted(lib, keys, what, style, this.settings.locale);
					out.push(...html.map((h) => htmlToMarkdown(h).trim()).filter(Boolean));
				}
				if (byLib.size > 1 || (what === "bib" && picked.length > (formatter.kind === "local" ? 150 : 50))) {
					new Notice("Items were formatted in groups (per library, and at most 150 per request), so ordering is per group.", 8000);
				}
				return out;
			} catch (e) {
				const msg = errorMessage(e);
				new Notice(/style/i.test(msg) || (e instanceof ZoteroError && e.kind === "http") ? `Zotero couldn't format with the style “${style}”. Check the style ID (for example apa, chicago-author-date or ieee). ${msg}` : msg, 12000);
				return [];
			}
		}
		new Notice("Inserted unformatted references: Zotero desktop isn't available and formatting with zotero.org is off in settings.", 10000);
		return picked.map((p) => (what === "bib" ? plainReference(p.item) : plainCitation(p.item)) + " %% unformatted %%");
	}

	async insertBibliography(editor: Editor): Promise<void> {
		const conn = await this.connect();
		if (!conn) return;
		const text = editor.getValue();
		const index = new NoteIndex(this.app, this.settings.backupFolder);
		const wanted = new Map<string, { lib: Library; key: string }>();
		const citekeys = new Set<string>();
		for (const m of text.matchAll(/\[[^\]]*@[^\]]*\]/g)) for (const k of m[0].matchAll(/@([\p{L}\p{N}_:.#$%&+?<>~/-]+)/gu)) if (k[1]) citekeys.add(k[1].replace(/[.:]+$/, ""));
		const active = this.app.workspace.getActiveFile();
		const linked = active ? this.app.metadataCache.getFileCache(active)?.links ?? [] : [];
		for (const l of linked) {
			const dest = this.app.metadataCache.getFirstLinkpathDest(l.link.split("#")[0] ?? "", active?.path ?? "");
			if (!dest) continue;
			const id = index.identityOf(dest);
			if (!id) continue;
			const [tag, key] = id.split("|");
			const lib = libraryFromTag(tag ?? "");
			if (lib && key) wanted.set(id, { lib, key });
		}
		const unresolved: string[] = [];
		for (const ck of citekeys) {
			const id = index.identityForCitekey(ck);
			if (id) {
				const [tag, key] = id.split("|");
				const lib = libraryFromTag(tag ?? "");
				if (lib && key) {
					wanted.set(id, { lib, key });
					continue;
				}
			}
			try {
				const hits = (await conn.client.searchEverything(USER_LIBRARY, ck)).filter((i) => resolveCitekey(i.data, i.key).value === ck);
				if (hits.length === 1 && hits[0]) wanted.set(`user|${hits[0].key}`, { lib: USER_LIBRARY, key: hits[0].key });
				else unresolved.push(ck);
			} catch {
				unresolved.push(ck);
			}
		}
		const insert = async (picked: { lib: Library; item: ZItem }[]) => {
			const lines = await this.formatItems(conn.client, picked, "bib", this.settings.bibliographyStyle);
			if (lines.length) editor.replaceSelection(lines.join("\n\n") + "\n");
			if (unresolved.length) new Notice(`No single Zotero item matched: ${unresolved.map((k) => `@${k}`).join(", ")}`, 10000);
		};
		if (!wanted.size) {
			new SearchModal(this.app, this, { mode: "pick", multi: true, onPick: (picked) => void insert(picked) }).open();
			return;
		}
		const picked: { lib: Library; item: ZItem }[] = [];
		const byLib = new Map<string, { lib: Library; keys: string[] }>();
		for (const w of wanted.values()) {
			const e = byLib.get(libraryTag(w.lib)) ?? { lib: w.lib, keys: [] };
			e.keys.push(w.key);
			byLib.set(libraryTag(w.lib), e);
		}
		try {
			for (const { lib, keys } of byLib.values()) for (const item of await conn.client.items(lib, keys)) picked.push({ lib, item });
		} catch (e) {
			new Notice(errorMessage(e), 10000);
			return;
		}
		await insert(picked);
	}

	/* ---------------- Template Doctor and migration ---------------- */

	async runDoctor(): Promise<void> {
		const reports: DoctorReport[] = [];
		for (const f of this.settings.importFormats) reports.push(await doctorTemplate(this.app, f.templatePath, f.name));
		new DoctorModal(this.app, reports).open();
	}

	async startMigration(): Promise<void> {
		const path = `${this.app.vault.configDir}/plugins/obsidian-zotero-desktop-connector/data.json`;
		let raw: string | null = null;
		if (!Platform.isMobile && (await this.app.vault.adapter.exists(path))) raw = await this.app.vault.adapter.read(path);
		if (raw !== null) {
			await this.openMigration(raw, path);
			return;
		}
		const candidates = this.app.vault.getFiles().filter((f) => f.extension === "json");
		if (!candidates.length) {
			new Notice(`Zotero Integration's settings weren't found. Copy its data.json (from ${this.app.vault.configDir}/plugins/obsidian-zotero-desktop-connector) into this vault, then run the migration again.`, 15000);
			return;
		}
		new Notice("Pick the copy of Zotero Integration's data.json in this vault.", 6000);
		new ChoiceModal(this.app, candidates, (f) => f.path, (f) => void this.app.vault.read(f).then((text) => this.openMigration(text, f.path))).open();
	}

	private async openMigration(raw: string, source: string): Promise<void> {
		let parsed: ZiSettings;
		try {
			parsed = JSON.parse(raw) as ZiSettings;
		} catch {
			new Notice(`${source} isn't valid JSON, so there's nothing to migrate.`, 10000);
			return;
		}
		const plan = planMigration(parsed);
		const doctor: DoctorReport[] = [];
		for (const f of plan.importFormats) doctor.push(await doctorTemplate(this.app, f.templatePath, f.name));
		const links = await planLinks(this.app, new NoteIndex(this.app, this.settings.backupFolder));
		new MigrationModal(this.app, this, source, plan, doctor, links).open();
	}
}

export function errorMessage(e: unknown): string {
	if (e instanceof ZoteroError) return e.message;
	if (e instanceof TemplateError) return e.describe();
	return e instanceof Error ? e.message : String(e);
}

function creatorNames(item: ZItem): string {
	const creators = (Array.isArray(item.data.creators) ? item.data.creators : []) as { lastName?: string; name?: string; creatorType?: string }[];
	const authors = creators.filter((c) => c.creatorType === "author");
	const names = (authors.length ? authors : creators).map((c) => c.lastName || c.name || "").filter(Boolean);
	if (!names.length) return "";
	if (names.length === 1) return names[0] ?? "";
	if (names.length === 2) return `${names[0] ?? ""} & ${names[1] ?? ""}`;
	return `${names[0] ?? ""} et al.`;
}

function yearOf(item: ZItem): string {
	const m = /\d{4}/.exec(item.meta?.parsedDate || str(item.data.date));
	return m ? m[0] : "n.d.";
}

export function plainCitation(item: ZItem): string {
	return `(${[creatorNames(item) || str(item.data.title), yearOf(item)].filter(Boolean).join(", ")})`;
}

export function plainReference(item: ZItem): string {
	const pub = str(item.data.publicationTitle) || str(item.data.proceedingsTitle) || str(item.data.bookTitle) || str(item.data.publisher);
	const doi = normalizeDoi(item.data.DOI);
	return [`${creatorNames(item) || "Anonymous"} (${yearOf(item)}).`, `${str(item.data.title)}.`, pub ? `*${pub}*.` : "", doi ? `https://doi.org/${doi}` : ""].filter(Boolean).join(" ");
}

/* ================================================================== */
/* Template Doctor                                                     */
/* ================================================================== */

export interface DoctorIssue {
	line: number;
	construct: string;
	message: string;
	workaround: string;
}

export interface DoctorReport {
	name: string;
	path: string;
	ok: boolean;
	issues: DoctorIssue[];
	notes: string[];
}

const IMAGE_FIELDS = /\b(imageRelativePath|imageBaseName|imageExtractedPath|imagePath)\b/;

/** Scans a template for every construct Zotero Relay can't run, not just the first. */
export function scanTemplate(src: string): { issues: DoctorIssue[]; notes: string[] } {
	const issues: DoctorIssue[] = [];
	const notes: string[] = [];
	let tokens: RawToken[];
	try {
		tokens = lex(src, {});
	} catch (e) {
		if (e instanceof TemplateError) return { issues: [{ line: e.line, construct: e.construct, message: e.message, workaround: "Close the tag or comment." }], notes };
		throw e;
	}
	for (const t of tokens) {
		if (t.kind === "text" || t.kind === "comment") continue;
		if (t.kind === "block") {
			const name = t.value.trim().split(/\s+/)[0] ?? "";
			const known = ["if", "elif", "elseif", "else", "endif", "for", "endfor", "set", "endset", "raw", "endraw", "verbatim", "endverbatim", "include", "persist", "endpersist"];
			if (name in UNSUPPORTED_TAGS) issues.push({ line: t.line, construct: name, message: `{% ${name} %} is not supported`, workaround: UNSUPPORTED_TAGS[name] ?? "" });
			else if (!known.includes(name)) issues.push({ line: t.line, construct: name, message: `Unknown tag {% ${name} %}`, workaround: "Remove the tag, or replace it with if, for, set or include." });
		}
		let exprTokens: ExprToken[] = [];
		try {
			exprTokens = tokenizeExpr(t.kind === "block" ? t.value.trim().replace(/^\S+/, "") : t.value, t.line);
		} catch (e) {
			if (e instanceof TemplateError) issues.push({ line: t.line, construct: e.construct, message: e.message, workaround: "Fix the expression." });
			continue;
		}
		exprTokens.forEach((tok, i) => {
			const next = exprTokens[i + 1];
			if (tok.t === "op" && tok.v === "|" && next && next.t === "name" && !(next.v in FILTERS)) {
				issues.push({ line: t.line, construct: `filter ${next.v}`, message: `The filter "${next.v}" is not supported`, workaround: `Remove it, or use a supported filter: ${SUPPORTED_FILTERS.join(", ")}.` });
			}
			if (tok.t === "name" && tok.v === "is" && next && next.t === "name" && next.v !== "not" && !(next.v in TESTS)) {
				issues.push({ line: t.line, construct: `is ${next.v}`, message: `The test "${next.v}" is not supported`, workaround: `Use one of: ${Object.keys(TESTS).filter((k) => /^[a-z]/.test(k)).join(", ")}.` });
			}
		});
	}
	if (IMAGE_FIELDS.test(src)) notes.push("Uses extracted annotation images (imageRelativePath and similar). Zotero Relay doesn't extract images; those fields are empty. Link to the annotation with annotation.desktopURI (and annotation.webURI on mobile) instead.");
	if (!issues.length) {
		try {
			TemplateEngine.parse(src, "template");
		} catch (e) {
			if (e instanceof TemplateError) issues.push({ line: e.line, construct: e.construct, message: e.message, workaround: "Fix the syntax on this line." });
		}
	}
	return { issues, notes };
}

async function doctorTemplate(app: App, templatePath: string, name: string): Promise<DoctorReport> {
	const raw = templatePath.trim();
	if (!raw) return { name, path: DEFAULT_TEMPLATE_PATH, ok: true, issues: [], notes: [] };
	const path = normalizePath(/\.[A-Za-z0-9]+$/.test(raw) ? raw : `${raw}.md`);
	const source = new VaultTemplateSource(app);
	const src = await source.read(path);
	if (src === null) return { name, path, ok: false, issues: [{ line: 0, construct: "template", message: `The template file ${path} doesn't exist in this vault`, workaround: "Copy the template into the vault, or fix the path in the import format." }], notes: [] };
	const { issues, notes } = scanTemplate(src);
	if (!issues.length) {
		try {
			await new TemplateEngine(source).load(path, src);
		} catch (e) {
			if (e instanceof TemplateError) issues.push({ line: e.line, construct: e.construct, message: `${e.path && e.path !== path ? `${e.path}: ` : ""}${e.message}`, workaround: "Fix the include path or the included template." });
		}
	}
	return { name, path, ok: !issues.length, issues, notes };
}

/* ================================================================== */
/* Migration from Zotero Integration                                   */
/* ================================================================== */

export interface ZiExportFormat {
	name?: string;
	outputPathTemplate?: string;
	templatePath?: string;
	cslStyle?: string;
	imageOutputPathTemplate?: string;
	imageBaseNameTemplate?: string;
	headerTemplatePath?: string;
	annotationTemplatePath?: string;
	footerTemplatePath?: string;
}

export interface ZiCiteFormat {
	name?: string;
	format?: string;
	cslStyle?: string;
	template?: string;
}

export interface ZiSettings {
	exportFormats?: ZiExportFormat[];
	citeFormats?: ZiCiteFormat[];
	noteImportFolder?: string;
	[key: string]: unknown;
}

export interface MigrationPlan {
	importFormats: ImportFormat[];
	citeFormats: CiteFormat[];
	bibliographyStyle: string;
	skipped: { name: string; reason: string }[];
	noteFolder: string;
	ignored: { key: string; value: string; reason: string }[];
}

const IGNORED_REASONS: [RegExp, string][] = [
	[/^pdfExportImage(DPI|Format|Quality)$/i, "Image extraction isn't part of Zotero Relay"],
	[/OCR|Tesseract|TessData/i, "OCR isn't part of Zotero Relay"],
	[/^database$/i, "Zotero Relay reads Zotero's own API, not Better BibTeX"],
	[/^port$/i, "Zotero Relay uses Zotero's local API on port 23119"],
	[/BetterBibTeX|bbt/i, "Better BibTeX options don't apply"],
];

export function planMigration(zi: ZiSettings): MigrationPlan {
	const importFormats: ImportFormat[] = [];
	const citeFormats: CiteFormat[] = [];
	const skipped: { name: string; reason: string }[] = [];
	let bibliographyStyle = "";
	for (const f of zi.exportFormats ?? []) {
		const name = f.name?.trim() || "Imported format";
		if (!f.templatePath?.trim()) {
			const split = f.headerTemplatePath || f.annotationTemplatePath || f.footerTemplatePath;
			skipped.push({ name, reason: split ? "Uses separate header, annotation and footer templates. Combine them into one template (put the annotation part inside {% for annotation in annotations %}), then add the format." : "Has no template path." });
			continue;
		}
		importFormats.push({ name, outputPath: f.outputPathTemplate?.trim() || DEFAULT_FORMAT.outputPath, templatePath: f.templatePath.trim(), cslStyle: f.cslStyle?.trim() ?? "" });
		if (f.imageOutputPathTemplate || f.imageBaseNameTemplate) skipped.push({ name: `${name}: image output`, reason: "Image extraction isn't part of Zotero Relay; image annotations link to Zotero instead." });
	}
	for (const c of zi.citeFormats ?? []) {
		const name = c.name?.trim() || "Imported citation";
		switch (c.format) {
			case "pandoc":
				citeFormats.push({ name, kind: "pandoc", cslStyle: "" });
				break;
			case "formatted-citation":
				citeFormats.push({ name, kind: "formatted", cslStyle: c.cslStyle?.trim() || "apa" });
				break;
			case "formatted-bibliography":
				bibliographyStyle = c.cslStyle?.trim() || bibliographyStyle;
				skipped.push({ name, reason: `Use “Insert bibliography”; its style will be set to ${c.cslStyle?.trim() || "apa"}.` });
				break;
			default:
				skipped.push({ name, reason: `The ${c.format ?? "unknown"} cite format isn't supported. Use Pandoc, a formatted citation, or a link to the note.` });
		}
	}
	const ignored: { key: string; value: string; reason: string }[] = [];
	for (const [key, value] of Object.entries(zi)) {
		if (["exportFormats", "citeFormats", "noteImportFolder"].includes(key)) continue;
		const reason = IGNORED_REASONS.find(([re]) => re.test(key))?.[1] ?? "Not used by Zotero Relay";
		const shown = typeof value === "string" ? value : JSON.stringify(value);
		ignored.push({ key, value: /key|token|secret/i.test(key) ? maskKey(String(value)) : (shown ?? "").slice(0, 80), reason });
	}
	return { importFormats, citeFormats, bibliographyStyle, skipped, noteFolder: zi.noteImportFolder ?? "", ignored };
}

/** Merges or replaces formats. Clashing names get a suffix so nothing is overwritten. */
export function applyMigration<T extends { name: string }>(existing: T[], incoming: T[], mode: "merge" | "replace"): T[] {
	if (mode === "replace") return incoming.map((f) => ({ ...f }));
	const out = existing.map((f) => ({ ...f }));
	for (const f of incoming) {
		let name = f.name;
		for (let n = 2; out.some((o) => o.name === name); n++) name = `${f.name} (${n})`;
		out.push({ ...f, name });
	}
	return out;
}

interface LinkPlan {
	proposals: { file: TFile; lib: string; key: string }[];
	ambiguous: { path: string; reason: string }[];
	citekeyOnly: TFile[];
}

/** Proposes zotero-key links for Zotero Integration notes. Ambiguous matches are listed, never guessed. */
async function planLinks(app: App, index: NoteIndex): Promise<LinkPlan> {
	const perNote: { file: TFile; ids: string[]; citekeys: string[] }[] = [];
	for (const file of index.files) {
		if (index.identityOf(file)) continue;
		const text = await app.vault.cachedRead(file);
		if (!text.includes("zotero://select")) continue;
		const links = selectLinks(text);
		perNote.push({ file, ids: [...new Set(links.filter((l) => l.key).map((l) => `${l.library}|${l.key}`))], citekeys: links.filter((l) => l.citekey).map((l) => l.citekey) });
	}
	const ambiguous: { path: string; reason: string }[] = [];
	const single = perNote.filter((n) => {
		if (n.ids.length > 1) ambiguous.push({ path: n.file.path, reason: `links to ${n.ids.length} different Zotero items` });
		return n.ids.length === 1;
	});
	const claims = new Map<string, TFile[]>();
	for (const n of single) push(claims, n.ids[0] ?? "", n.file);
	const proposals: { file: TFile; lib: string; key: string }[] = [];
	for (const [id, files] of claims) {
		const [lib, key] = id.split("|");
		if (files.length > 1) {
			files.forEach((f) => ambiguous.push({ path: f.path, reason: `${files.length} notes link to the same item (${key ?? ""})` }));
			continue;
		}
		const already = index.identifiedNotes().some((n) => `${n.lib}|${n.key}` === id);
		if (already && files[0]) {
			ambiguous.push({ path: files[0].path, reason: `another note already has zotero-key ${key ?? ""}` });
			continue;
		}
		if (files[0] && lib && key) proposals.push({ file: files[0], lib, key });
	}
	const citekeyOnly = perNote.filter((n) => !n.ids.length && n.citekeys.length).map((n) => n.file);
	return { proposals, ambiguous, citekeyOnly };
}

/* ================================================================== */
/* Modals                                                              */
/* ================================================================== */

interface Picked {
	lib: Library;
	item: ZItem;
}

interface SearchOptions {
	mode: "import" | "pick";
	multi?: boolean;
	query?: string;
	onPick?: (picked: Picked[], client: ZoteroClient) => void;
}

/** Search Zotero: debounced, stale results dropped, multi-select, format picker. */
class SearchModal extends Modal {
	private client: ZoteroClient | null = null;
	private lib: Library = USER_LIBRARY;
	private generation = 0;
	private timer = 0;
	private selected = new Map<string, Picked>();
	private inputEl!: HTMLInputElement;
	private statusEl!: HTMLElement;
	private listEl!: HTMLElement;
	private libSelect!: HTMLSelectElement;
	private formatSelect: HTMLSelectElement | null = null;
	private submitBtn!: HTMLButtonElement;
	private noteEl!: HTMLElement;

	constructor(
		app: App,
		private plugin: ZoteroRelayPlugin,
		private opts: SearchOptions,
	) {
		super(app);
	}

	private get multi(): boolean {
		return this.opts.mode === "import" || this.opts.multi === true;
	}

	onOpen(): void {
		this.setTitle(this.opts.mode === "import" ? "Import from Zotero" : "Choose from Zotero");
		this.modalEl.addClass("zotero-relay-search");
		const { contentEl } = this;
		const bar = contentEl.createDiv({ cls: "zotero-relay-search-bar" });
		this.inputEl = bar.createEl("input", { type: "search", placeholder: "Title, creator or year", value: this.opts.query ?? "" });
		this.libSelect = bar.createEl("select", { cls: "dropdown" });
		this.libSelect.createEl("option", { text: USER_LIBRARY.name, value: "user" });
		this.libSelect.disabled = true;
		this.noteEl = contentEl.createDiv({ cls: "zotero-relay-muted" });
		this.statusEl = contentEl.createDiv({ cls: "zotero-relay-muted", text: "Connecting to Zotero…" });
		this.listEl = contentEl.createDiv({ cls: "zotero-relay-results" });
		const footer = contentEl.createDiv({ cls: "zotero-relay-footer" });
		if (this.opts.mode === "import") {
			footer.createSpan({ text: "Import format " });
			this.formatSelect = footer.createEl("select", { cls: "dropdown" });
			for (const f of this.plugin.settings.importFormats) this.formatSelect.createEl("option", { text: f.name, value: f.name });
		}
		this.submitBtn = footer.createEl("button", { cls: "mod-cta", text: this.opts.mode === "import" ? "Import" : "Insert" });
		this.submitBtn.disabled = true;
		this.submitBtn.addEventListener("click", () => this.submit());
		if (!this.multi) this.submitBtn.hide();

		this.inputEl.addEventListener("input", () => this.schedule());
		this.inputEl.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				window.clearTimeout(this.timer);
				void this.search();
			}
		});
		this.libSelect.addEventListener("change", () => {
			const tag = this.libSelect.value;
			this.lib = tag === "user" ? USER_LIBRARY : this.groups.find((g) => libraryTag(g) === tag) ?? USER_LIBRARY;
			void this.search();
		});
		window.setTimeout(() => this.inputEl.focus(), 0);
		void this.init();
	}

	private groups: Library[] = [];

	private async init(): Promise<void> {
		const conn = await this.plugin.tryConnect();
		if ("error" in conn) {
			this.statusEl.setText(conn.error);
			this.statusEl.addClass("zotero-relay-error");
			return;
		}
		this.client = conn.client;
		this.noteEl.setText(conn.note || "Reading from Zotero on this computer.");
		this.groups = await this.plugin.groups(conn.client);
		for (const g of this.groups) this.libSelect.createEl("option", { text: `${g.name} (group)`, value: libraryTag(g) });
		this.libSelect.disabled = !this.groups.length;
		await this.search();
	}

	private schedule(): void {
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => void this.search(), 300);
	}

	private shown = 0;
	private nextStart: number | null = null;
	private moreBtn: HTMLButtonElement | null = null;

	private async search(more = false): Promise<void> {
		if (!this.client) return;
		const generation = more ? this.generation : ++this.generation;
		const query = this.inputEl.value.trim();
		this.statusEl.removeClass("zotero-relay-error");
		if (!more) this.statusEl.setText(query ? "Searching…" : "Loading recent items…");
		if (this.moreBtn) this.moreBtn.disabled = true;
		try {
			const page = await this.client.searchPage(this.lib, query, more ? this.nextStart ?? 0 : 0);
			if (generation !== this.generation) return;
			if (!more) {
				this.listEl.empty();
				this.shown = 0;
			}
			this.nextStart = page.next;
			this.shown += page.items.length;
			this.render(page.items);
			const counted = page.total > this.shown && query ? `${this.shown} of ${page.total} results` : plural(this.shown, "result");
			this.statusEl.setText(this.shown ? (query ? counted : "Recently modified") : "Nothing found.");
			this.renderMore();
		} catch (e) {
			if (generation !== this.generation) return;
			this.statusEl.setText(errorMessage(e));
			this.statusEl.addClass("zotero-relay-error");
		}
	}

	private renderMore(): void {
		this.moreBtn?.remove();
		this.moreBtn = null;
		if (this.nextStart === null) return;
		this.moreBtn = this.listEl.createEl("button", { cls: "zotero-relay-more", text: "Load more" });
		this.moreBtn.addEventListener("click", () => void this.search(true));
	}

	private render(items: ZItem[]): void {
		for (const item of items) {
			const id = `${libraryTag(this.lib)}|${item.key}`;
			const row = this.listEl.createDiv({ cls: "zotero-relay-result" });
			let box: HTMLInputElement | null = null;
			if (this.multi) {
				box = row.createEl("input", { type: "checkbox" });
				box.checked = this.selected.has(id);
			}
			const body = row.createDiv({ cls: "zotero-relay-result-body" });
			const titleLine = body.createDiv({ cls: "zotero-relay-result-title", text: str(item.data.title) || "(untitled)" });
			if (this.lib.type === "group") titleLine.createSpan({ cls: "zotero-relay-badge", text: this.lib.name });
			const citekey = resolveCitekey(item.data, item.key);
			const meta = [item.meta?.creatorSummary ?? "", yearOf(item), citekey.source === "item-key" ? "" : `@${citekey.value}`].filter((s) => s && s !== "n.d.");
			body.createDiv({ cls: "zotero-relay-muted", text: meta.join(" · ") });
			const toggle = () => {
				if (!this.multi) {
					this.selected.clear();
					this.selected.set(id, { lib: this.lib, item });
					this.submit();
					return;
				}
				if (this.selected.has(id)) this.selected.delete(id);
				else this.selected.set(id, { lib: this.lib, item });
				if (box) box.checked = this.selected.has(id);
				row.toggleClass("is-selected", this.selected.has(id));
				this.updateButton();
			};
			row.toggleClass("is-selected", this.selected.has(id));
			row.addEventListener("click", (e) => {
				if (e.target === box) {
					e.stopPropagation();
				}
				toggle();
			});
		}
	}

	private updateButton(): void {
		const n = this.selected.size;
		this.submitBtn.disabled = n === 0;
		this.submitBtn.setText(`${this.opts.mode === "import" ? "Import" : "Insert"}${n > 1 ? ` ${n}` : ""}`);
	}

	private submit(): void {
		const client = this.client;
		if (!client || !this.selected.size) return;
		const picked = [...this.selected.values()];
		this.close();
		if (this.opts.mode === "import") {
			const format = this.plugin.formatByName(this.formatSelect?.value ?? "");
			void this.plugin.importItems(client, picked, format);
		} else this.opts.onPick?.(picked, client);
	}

	onClose(): void {
		window.clearTimeout(this.timer);
		this.generation++;
		this.contentEl.empty();
	}
}

class ConfirmModal extends Modal {
	private resolve: (ok: boolean) => void = () => {};
	private decided = false;
	constructor(
		app: App,
		private planned: PlannedNote[],
		private problems: ItemResult[],
	) {
		super(app);
	}

	ask(): Promise<boolean> {
		return new Promise((resolve) => {
			this.resolve = resolve;
			this.open();
		});
	}

	onOpen(): void {
		const updates = this.planned.filter((p) => p.file && !p.unchanged);
		const creates = this.planned.filter((p) => !p.file);
		this.setTitle(`Update ${plural(updates.length, "note")}?`);
		const { contentEl } = this;
		contentEl.createEl("p", { text: "Each note's current version is backed up first. Text inside persist blocks stays as you left it." });
		const list = contentEl.createEl("ul", { cls: "zotero-relay-list" });
		for (const p of updates) {
			const li = list.createEl("li");
			li.createEl("strong", { text: p.path });
			const bits = [`${plural(p.stats.blocksKept, "section")} kept`, `${plural(p.stats.annotationsAdded, "annotation")} added`];
			if (p.stats.propertiesKept) bits.push(`${p.stats.propertiesKept} ${p.stats.propertiesKept === 1 ? "property" : "properties"} kept`);
			if (p.stats.orphanBlocks.length) bits.push(`${plural(p.stats.orphanBlocks.length, "old persist block")} moved to the end`);
			li.createSpan({ text: ` — ${bits.join(", ")}` });
		}
		if (creates.length) contentEl.createEl("p", { text: `Also creating ${plural(creates.length, "new note")}.` });
		const unchanged = this.planned.length - updates.length - creates.length;
		if (unchanged) contentEl.createEl("p", { cls: "zotero-relay-muted", text: `${unchanged} already up to date.` });
		if (this.problems.length) contentEl.createEl("p", { cls: "zotero-relay-muted", text: `${plural(this.problems.length, "item")} can't be imported; details follow after writing.` });
		new Setting(contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.finish(false)))
			.addButton((b) =>
				b
					.setButtonText("Update")
					.setCta()
					.onClick(() => this.finish(true)),
			);
	}

	private finish(ok: boolean): void {
		this.decided = true;
		this.resolve(ok);
		this.close();
	}

	onClose(): void {
		if (!this.decided) this.resolve(false);
		this.contentEl.empty();
	}
}

const STATUS_LABEL: Record<ResultStatus, string> = { created: "Created", updated: "Updated", unchanged: "Unchanged", skipped: "Skipped", failed: "Failed", cancelled: "Cancelled" };

class ResultsModal extends Modal {
	constructor(
		app: App,
		private summary: string,
		private results: ItemResult[],
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle("Zotero Relay");
		const { contentEl } = this;
		contentEl.createEl("p", { cls: "zotero-relay-summary", text: this.summary });
		const list = contentEl.createEl("ul", { cls: "zotero-relay-list" });
		for (const r of this.results) {
			const li = list.createEl("li", { cls: `zotero-relay-status-${r.status}` });
			li.createSpan({ cls: "zotero-relay-badge", text: STATUS_LABEL[r.status] });
			const target = r.path ? this.app.vault.getAbstractFileByPath(r.path) : null;
			if (target instanceof TFile) {
				const a = li.createEl("a", { text: ` ${r.title}`, href: "#" });
				a.addEventListener("click", (e) => {
					e.preventDefault();
					void this.app.workspace.getLeaf(false).openFile(target);
					this.close();
				});
			} else li.createSpan({ text: ` ${r.title}` });
			if (r.message) li.createDiv({ cls: "zotero-relay-muted", text: r.message });
		}
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

class ChoiceModal<T> extends FuzzySuggestModal<T> {
	constructor(
		app: App,
		private items: T[],
		private label: (item: T) => string,
		private choose: (item: T) => void,
	) {
		super(app);
	}
	getItems(): T[] {
		return this.items;
	}
	getItemText(item: T): string {
		return this.label(item);
	}
	onChooseItem(item: T): void {
		this.choose(item);
	}
}

/** The exact data a template receives for one item, with a live preview of any import format. */
class TemplateDataModal extends Modal {
	private data: Record<string, unknown> | null = null;
	constructor(
		app: App,
		private plugin: ZoteroRelayPlugin,
		private client: ZoteroClient,
		private lib: Library,
		private key: string,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle("Template data");
		this.modalEl.addClass("zotero-relay-data");
		this.contentEl.createDiv({ cls: "zotero-relay-muted", text: "Loading…" });
		void this.load();
	}

	private async load(): Promise<void> {
		const { contentEl } = this;
		try {
			const format = this.plugin.settings.importFormats[0] ?? DEFAULT_FORMAT;
			const collections = await this.client.collections(this.lib).catch(() => new Map<string, string>());
			const bundle = await fetchItemBundle(this.client, this.lib, this.key, format.cslStyle, this.plugin.settings.locale, collections);
			const index = new NoteIndex(this.app, this.plugin.settings.backupFolder);
			const citekey = resolveCitekey(bundle.item.data, this.key);
			const found = await index.find(libraryTag(this.lib), this.key, citekey.source === "item-key" ? "" : citekey.value);
			let lastImport: Moment | null = null;
			let existing = false;
			if (found && "file" in found) {
				existing = true;
				try {
					lastImport = parseImportFooter(await this.app.vault.read(found.file));
				} catch {
					lastImport = null;
				}
			}
			this.data = buildTemplateData({
				lib: this.lib,
				item: bundle.item,
				children: bundle.children,
				annotations: bundle.annotations,
				collections,
				webUserId: this.client.kind === "web" ? this.client.userId : this.plugin.settings.webUserId,
				importDate: moment(),
				lastImportDate: lastImport,
				isFirstImport: !existing,
				textCleanup: this.plugin.settings.textCleanup,
				htmlToMd: (html) => htmlToMarkdown(html),
			});
		} catch (e) {
			contentEl.empty();
			contentEl.createDiv({ cls: "zotero-relay-error", text: errorMessage(e) });
			return;
		}
		contentEl.empty();
		const json = JSON.stringify(this.data, null, 2);
		const bar = contentEl.createDiv({ cls: "zotero-relay-search-bar" });
		const filter = bar.createEl("input", { type: "search", placeholder: "Filter variables" });
		const copy = bar.createEl("button", { text: "Copy as JSON" });
		copy.addEventListener("click", () => {
			void navigator.clipboard.writeText(json).then(() => new Notice("Template data copied."));
		});
		const pre = contentEl.createEl("pre", { cls: "zotero-relay-pre", text: json });
		filter.addEventListener("input", () => {
			const q = filter.value.trim().toLowerCase();
			const data = this.data ?? {};
			const shown = q ? Object.fromEntries(Object.entries(data).filter(([k]) => k.toLowerCase().includes(q))) : data;
			pre.setText(JSON.stringify(shown, null, 2));
		});
		const previewBar = contentEl.createDiv({ cls: "zotero-relay-search-bar" });
		previewBar.createSpan({ text: "Preview " });
		const select = previewBar.createEl("select", { cls: "dropdown" });
		for (const f of this.plugin.settings.importFormats) select.createEl("option", { text: f.name, value: f.name });
		const preview = contentEl.createEl("pre", { cls: "zotero-relay-pre" });
		const render = async () => {
			const format = this.plugin.formatByName(select.value);
			const engine = new TemplateEngine(new VaultTemplateSource(this.app));
			try {
				const tpl = format.templatePath.trim() ? await engine.load(normalizePath(/\.[A-Za-z0-9]+$/.test(format.templatePath.trim()) ? format.templatePath.trim() : `${format.templatePath.trim()}.md`)) : await engine.load(DEFAULT_TEMPLATE_PATH, DEFAULT_TEMPLATE);
				preview.removeClass("zotero-relay-error");
				preview.setText(engine.render(tpl, this.data ?? {}, { existing: new Map(), used: new Set() }));
			} catch (e) {
				preview.addClass("zotero-relay-error");
				preview.setText(e instanceof TemplateError ? `${e.describe()}${e.construct ? ` (${e.construct})` : ""}` : errorMessage(e));
			}
		};
		select.addEventListener("change", () => void render());
		void render();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class DoctorModal extends Modal {
	constructor(
		app: App,
		private reports: DoctorReport[],
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle("Template Doctor");
		renderDoctor(this.contentEl, this.reports);
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

function renderDoctor(el: HTMLElement, reports: DoctorReport[]): void {
	for (const r of reports) {
		const box = el.createDiv({ cls: "zotero-relay-doctor" });
		const head = box.createDiv();
		head.createSpan({ cls: `zotero-relay-badge ${r.ok ? "is-ok" : "is-bad"}`, text: r.ok ? "Compatible" : "Needs changes" });
		head.createSpan({ text: ` ${r.name} — ${r.path}` });
		if (r.issues.length) {
			const ul = box.createEl("ul", { cls: "zotero-relay-list" });
			for (const i of r.issues) {
				const li = ul.createEl("li");
				li.createSpan({ text: `${i.line ? `Line ${i.line}: ` : ""}${i.message}` });
				if (i.workaround) li.createDiv({ cls: "zotero-relay-muted", text: i.workaround });
			}
		}
		for (const n of r.notes) box.createDiv({ cls: "zotero-relay-muted", text: n });
	}
}

class MigrationModal extends Modal {
	private keep = new Set<string>();
	private appliedFormat = "";
	constructor(
		app: App,
		private plugin: ZoteroRelayPlugin,
		private source: string,
		private plan: MigrationPlan,
		private doctor: DoctorReport[],
		private links: LinkPlan,
	) {
		super(app);
		links.proposals.forEach((p) => this.keep.add(p.file.path));
	}

	onOpen(): void {
		this.setTitle("Migrate from Zotero Integration");
		this.modalEl.addClass("zotero-relay-migration");
		const { contentEl } = this;
		const plan = this.plan;
		contentEl.createEl("p", { cls: "zotero-relay-muted", text: `Dry run of ${this.source}. Nothing has changed yet, and Zotero Integration's files are never edited.` });

		contentEl.createEl("h3", { text: "Import formats" });
		if (!plan.importFormats.length) contentEl.createEl("p", { text: "None to migrate." });
		const table = contentEl.createEl("table", { cls: "zotero-relay-table" });
		if (plan.importFormats.length) {
			const head = table.createEl("tr");
			["Name", "Output path", "Template", "CSL style"].forEach((h) => head.createEl("th", { text: h }));
			for (const f of plan.importFormats) {
				const tr = table.createEl("tr");
				[f.name, f.outputPath, f.templatePath, f.cslStyle || "—"].forEach((c) => tr.createEl("td", { text: c }));
			}
		}
		contentEl.createEl("h3", { text: "Template Doctor" });
		renderDoctor(contentEl, this.doctor);

		contentEl.createEl("h3", { text: "Cite formats" });
		const cites = contentEl.createEl("ul", { cls: "zotero-relay-list" });
		for (const c of plan.citeFormats) cites.createEl("li", { text: `${c.name}: ${c.kind}${c.cslStyle ? ` (${c.cslStyle})` : ""}` });
		if (plan.bibliographyStyle) cites.createEl("li", { text: `Bibliography style: ${plan.bibliographyStyle}` });
		if (!plan.citeFormats.length && !plan.bibliographyStyle) cites.createEl("li", { text: "None to migrate." });

		if (plan.skipped.length) {
			contentEl.createEl("h3", { text: "Not migrated" });
			const ul = contentEl.createEl("ul", { cls: "zotero-relay-list" });
			for (const s of plan.skipped) ul.createEl("li", { text: `${s.name}: ${s.reason}` });
		}
		contentEl.createEl("h3", { text: "Ignored settings" });
		const ign = contentEl.createEl("ul", { cls: "zotero-relay-list" });
		if (plan.noteFolder) ign.createEl("li", { text: `Note import folder (${plan.noteFolder}): Zotero Relay puts each note where its import format's output path says.` });
		for (const i of plan.ignored) ign.createEl("li", { text: `${i.key} = ${i.value}: ${i.reason}` });

		new Setting(contentEl)
			.setName("Add the formats")
			.setDesc("Merge keeps your current formats and adds these alongside. Replace swaps your formats for these.")
			.addButton((b) => b.setButtonText("Merge").onClick(() => void this.apply("merge")))
			.addButton((b) => b.setButtonText("Replace").onClick(() => void this.apply("replace")));

		contentEl.createEl("h3", { text: "Existing notes" });
		const l = this.links;
		contentEl.createEl("p", { text: `${plural(l.proposals.length, "note")} link to exactly one Zotero item. Adding zotero-key and zotero-library to them lets Zotero Relay update them later. Only their properties change.` });
		const ul = contentEl.createEl("ul", { cls: "zotero-relay-list zotero-relay-scroll" });
		for (const p of l.proposals) {
			const li = ul.createEl("li");
			const box = li.createEl("input", { type: "checkbox" });
			box.checked = true;
			box.addEventListener("change", () => (box.checked ? this.keep.add(p.file.path) : this.keep.delete(p.file.path)));
			li.createSpan({ text: ` ${p.file.path} → ${p.lib} ${p.key}` });
		}
		if (l.ambiguous.length) {
			contentEl.createEl("p", { text: `For review (not linked, never guessed): ${l.ambiguous.length}` });
			const amb = contentEl.createEl("ul", { cls: "zotero-relay-list zotero-relay-scroll" });
			for (const a of l.ambiguous) amb.createEl("li", { text: `${a.path}: ${a.reason}` });
		}
		if (l.citekeyOnly.length) contentEl.createEl("p", { cls: "zotero-relay-muted", text: `${plural(l.citekeyOnly.length, "note")} link by citekey only; open each and run “Update this note from Zotero” to link it.` });
		new Setting(contentEl).addButton((b) =>
			b
				.setButtonText("Link the checked notes")
				.setDisabled(!l.proposals.length)
				.onClick(() => void this.linkNotes()),
		);
	}

	private async apply(mode: "merge" | "replace"): Promise<void> {
		const s = this.plugin.settings;
		const before = mode === "merge" ? s.importFormats.length : 0;
		s.importFormats = applyMigration(s.importFormats, this.plan.importFormats, mode);
		this.appliedFormat = this.plan.importFormats.length ? s.importFormats[before]?.name ?? "" : "";
		if (!s.importFormats.length) s.importFormats = [{ ...DEFAULT_FORMAT }];
		s.citeFormats = applyMigration(s.citeFormats, this.plan.citeFormats, mode);
		if (this.plan.bibliographyStyle) s.bibliographyStyle = this.plan.bibliographyStyle;
		await this.plugin.saveSettings();
		new Notice(`${mode === "merge" ? "Added" : "Replaced with"} ${plural(this.plan.importFormats.length, "import format")} and ${plural(this.plan.citeFormats.length, "cite format")}.`);
	}

	private async linkNotes(): Promise<void> {
		let n = 0;
		for (const p of this.links.proposals) {
			if (!this.keep.has(p.file.path)) continue;
			const lib = libraryFromTag(p.lib);
			if (!lib) continue;
			await this.app.fileManager.processFrontMatter(p.file, (fm: Record<string, unknown>) => {
				fm["zotero-key"] = p.key;
				fm["zotero-library"] = p.lib;
				fm["zotero-uri"] = desktopUri(lib, p.key);
				if (this.appliedFormat && !fm["zotero-format"]) fm["zotero-format"] = this.appliedFormat;
			});
			n++;
		}
		const format = this.appliedFormat ? ` They'll update with the “${this.appliedFormat}” format.` : " Add the formats first if these notes should keep their Zotero Integration template; otherwise they update with your first import format.";
		new Notice(`Linked ${plural(n, "note")}. “Update all Zotero notes” now includes them.${format}`, 12000);
		this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class DiagnosticsModal extends Modal {
	constructor(
		app: App,
		private plugin: ZoteroRelayPlugin,
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle("Zotero connection");
		void this.run();
	}
	private async run(): Promise<void> {
		const s = this.plugin.settings;
		const lines: [string, string][] = [
			["Platform", Platform.isMobile ? "Mobile" : "Desktop"],
			["Connection mode", { auto: "Auto", desktop: "Desktop only", web: "Web only" }[s.connection]],
			["Web API key", maskKey(s.webApiKey.trim())],
			["zotero.org user ID", s.webUserId || "(not looked up yet)"],
		];
		const pre = this.contentEl.createEl("pre", { cls: "zotero-relay-pre", text: "Checking…" });
		if (!Platform.isMobile) {
			const started = Date.now();
			const state = await probeLocal(obsidianHttp);
			lines.push(["Zotero desktop", `${{ ok: "answering (200)", off: "running, local access off (403)", unreachable: "not reachable (closed, or slower than 750 ms)" }[state]} in ${Date.now() - started} ms`]);
		}
		const conn = await this.plugin.tryConnect();
		if ("error" in conn) lines.push(["Result", conn.error]);
		else {
			lines.push(["Source used", conn.client.kind === "local" ? "Zotero desktop (localhost:23119)" : "zotero.org web API"]);
			try {
				const groups = await conn.client.groups();
				lines.push(["Group libraries", groups.length ? groups.map((g) => g.name).join(", ") : "none"]);
			} catch (e) {
				lines.push(["Group libraries", errorMessage(e)]);
			}
		}
		pre.setText(lines.map(([k, v]) => `${k}: ${v}`).join("\n"));
		new Setting(this.contentEl).addButton((b) =>
			b.setButtonText("Copy").onClick(() => {
				void navigator.clipboard.writeText(pre.getText());
				new Notice("Diagnostics copied. The API key is masked.");
			}),
		);
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

/** Edits a list of formats: import formats or cite formats. */
class FormatsModal extends Modal {
	constructor(
		app: App,
		private plugin: ZoteroRelayPlugin,
		private which: "import" | "cite",
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle(this.which === "import" ? "Import formats" : "Cite formats");
		this.draw();
	}
	private draw(): void {
		const { contentEl } = this;
		contentEl.empty();
		const s = this.plugin.settings;
		const save = () => void this.plugin.saveSettings();
		if (this.which === "import") {
			contentEl.createEl("p", { cls: "zotero-relay-muted", text: "Output paths are templates too, such as Literature/{{citekey}}.md. Leave the template empty for the built-in note with Method, Data, Findings and Gaps sections." });
			s.importFormats.forEach((f, i) => {
				new Setting(contentEl).setName(f.name || `Format ${i + 1}`).setHeading().addExtraButton((b) =>
					b
						.setIcon("trash")
						.setTooltip("Delete this format")
						.setDisabled(s.importFormats.length <= 1)
						.onClick(() => {
							s.importFormats.splice(i, 1);
							save();
							this.draw();
						}),
				);
				new Setting(contentEl).setName("Name").addText((t) => t.setValue(f.name).onChange((v) => ((f.name = v), save())));
				new Setting(contentEl).setName("Output path").addText((t) => t.setPlaceholder(DEFAULT_FORMAT.outputPath).setValue(f.outputPath).onChange((v) => ((f.outputPath = v), save())));
				new Setting(contentEl).setName("Template file").setDesc("A note in this vault. Empty uses the built-in template.").addText((t) => t.setPlaceholder("Templates/Literature note.md").setValue(f.templatePath).onChange((v) => ((f.templatePath = v), save())));
				new Setting(contentEl).setName("Bibliography style").setDesc("Zotero style ID for the bibliography variable, such as apa. Empty skips it.").addText((t) => t.setValue(f.cslStyle).onChange((v) => ((f.cslStyle = v), save())));
			});
			new Setting(contentEl).addButton((b) =>
				b.setButtonText("Add format").onClick(() => {
					s.importFormats.push({ ...DEFAULT_FORMAT, name: `Format ${s.importFormats.length + 1}` });
					save();
					this.draw();
				}),
			);
		} else {
			s.citeFormats.forEach((f, i) => {
				new Setting(contentEl)
					.setName("Name")
					.addText((t) => t.setValue(f.name).onChange((v) => ((f.name = v), save())))
					.addDropdown((d) =>
						d
							.addOptions({ pandoc: "Pandoc [@key]", formatted: "Formatted citation", link: "Link to the note" })
							.setValue(f.kind)
							.onChange((v) => {
								f.kind = v === "formatted" || v === "link" ? v : "pandoc";
								save();
								this.draw();
							}),
					)
					.addExtraButton((b) =>
						b.setIcon("trash").onClick(() => {
							s.citeFormats.splice(i, 1);
							save();
							this.draw();
						}),
					);
				if (f.kind === "formatted") new Setting(contentEl).setName("Citation style").setDesc("Zotero style ID, such as apa, chicago-author-date or ieee.").addText((t) => t.setValue(f.cslStyle).onChange((v) => ((f.cslStyle = v), save())));
			});
			new Setting(contentEl).addButton((b) =>
				b.setButtonText("Add cite format").onClick(() => {
					s.citeFormats.push({ name: "Pandoc citation", kind: "pandoc", cslStyle: "" });
					save();
					this.draw();
				}),
			);
		}
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

/* ================================================================== */
/* Settings tab                                                        */
/* ================================================================== */

const KEY_DESC =
	"Optional. Used on mobile, and on desktop when Zotero isn't running. Create a read-only key at zotero.org/settings/keys. It's stored in this plugin's data.json, which travels with a synced vault.";
const CONNECTION_DESC = "Auto uses Zotero on this computer when it's running and zotero.org otherwise (always zotero.org on mobile). zotero.org shows what was last synced there and needs a connection.";

type TextKey = "webApiKey" | "backupFolder" | "bibliographyStyle" | "locale";
type ToggleKey = "textCleanup" | "openAfterImport" | "createNoteForLink" | "formatWithWeb";

class ZoteroRelaySettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: ZoteroRelayPlugin,
	) {
		super(app, plugin);
	}

	/** Declarative settings for Obsidian 1.13 and later, which also makes them searchable. */
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				heading: "Connection",
				items: [
					{ name: "Connection", desc: CONNECTION_DESC, control: { type: "dropdown", key: "connection", options: { auto: "Auto", desktop: "Desktop only", web: "Web only" } } },
					{ name: "Web API key", desc: KEY_DESC, control: { type: "text", key: "webApiKey", placeholder: "Paste a read-only key" } },
					{ name: "Check the connection", desc: "Shows which source Zotero Relay would use, with the key masked.", action: () => new DiagnosticsModal(this.app, this.plugin).open() },
				],
			},
			{
				type: "group",
				heading: "Notes",
				items: [
					{ name: "Import formats", desc: "Output path, template and bibliography style for each kind of note.", action: () => new FormatsModal(this.app, this.plugin, "import").open() },
					{ name: "Backup folder", desc: "The previous version of a note is saved here before each update (last 5 per note).", control: { type: "text", key: "backupFolder", placeholder: DEFAULT_SETTINGS.backupFolder } },
					{ name: "Clean up annotation text", desc: "Rejoin words hyphenated across line breaks and replace ligatures such as ﬁ.", control: { type: "toggle", key: "textCleanup" } },
					{ name: "Open the note after a single import", desc: "Open the note when you import one item.", control: { type: "toggle", key: "openAfterImport" } },
				],
			},
			{
				type: "group",
				heading: "Citations",
				items: [
					{ name: "Cite formats", desc: "Pandoc citations, formatted citations or links to notes.", action: () => new FormatsModal(this.app, this.plugin, "cite").open() },
					{ name: "Bibliography style", desc: "Zotero style ID, such as apa, chicago-author-date or ieee.", control: { type: "text", key: "bibliographyStyle", placeholder: "apa" } },
					{ name: "Locale", desc: "Language for formatted citations and bibliographies.", control: { type: "text", key: "locale", placeholder: "en-US" } },
					{ name: "Format with zotero.org", desc: "When Zotero desktop isn't available, send item requests to zotero.org to format them. Off: an unformatted line is inserted.", control: { type: "toggle", key: "formatWithWeb" } },
					{ name: "Create missing notes for links", desc: "When linking to an item without a note, import it first.", control: { type: "toggle", key: "createNoteForLink" } },
				],
			},
			{
				type: "group",
				heading: "Tools",
				items: [
					{ name: "Migrate from Zotero Integration", desc: "Dry run first: formats, templates, cite formats and ignored settings.", action: () => void this.plugin.startMigration() },
					{ name: "Template Doctor", desc: "Check each import format's template.", action: () => void this.plugin.runDoctor() },
				],
			},
		];
	}

	getControlValue(key: string): unknown {
		return this.plugin.settings[key as keyof ZoteroRelaySettings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const settings = this.plugin.settings as unknown as Record<string, unknown>;
		settings[key] = value;
		if (key === "webApiKey") this.plugin.settings.webUserId = "";
		await this.plugin.saveSettings();
	}

	/** Settings page for Obsidian versions before 1.13, which have no declarative settings. */
	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const settings = this.plugin.settings;
		const save = async () => this.plugin.saveSettings();
		const text = (name: string, desc: string, key: TextKey, placeholder: string) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addText((input) =>
					input
						.setPlaceholder(placeholder)
						.setValue(settings[key])
						.onChange(async (value) => {
							settings[key] = value;
							if (key === "webApiKey") settings.webUserId = "";
							await save();
						}),
				);
		const toggle = (name: string, desc: string, key: ToggleKey) =>
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addToggle((input) =>
					input.setValue(settings[key]).onChange(async (value) => {
						settings[key] = value;
						await save();
					}),
				);
		const button = (name: string, desc: string, label: string, run: () => void) => new Setting(containerEl).setName(name).setDesc(desc).addButton((b) => b.setButtonText(label).onClick(run));

		new Setting(containerEl).setName("Connection").setHeading();
		new Setting(containerEl)
			.setName("Connection")
			.setDesc(CONNECTION_DESC)
			.addDropdown((d) =>
				d
					.addOptions({ auto: "Auto", desktop: "Desktop only", web: "Web only" })
					.setValue(settings.connection)
					.onChange(async (v) => {
						settings.connection = v === "desktop" || v === "web" ? v : "auto";
						await save();
					}),
			);
		text("Web API key", KEY_DESC, "webApiKey", "Paste a read-only key");
		button("Check the connection", "Shows which source Zotero Relay would use, with the key masked.", "Check", () => new DiagnosticsModal(this.app, this.plugin).open());

		new Setting(containerEl).setName("Notes").setHeading();
		button("Import formats", "Output path, template and bibliography style for each kind of note.", "Edit", () => new FormatsModal(this.app, this.plugin, "import").open());
		text("Backup folder", "The previous version of a note is saved here before each update (last 5 per note).", "backupFolder", DEFAULT_SETTINGS.backupFolder);
		toggle("Clean up annotation text", "Rejoin words hyphenated across line breaks and replace ligatures such as ﬁ.", "textCleanup");
		toggle("Open the note after a single import", "Open the note when you import one item.", "openAfterImport");

		new Setting(containerEl).setName("Citations").setHeading();
		button("Cite formats", "Pandoc citations, formatted citations or links to notes.", "Edit", () => new FormatsModal(this.app, this.plugin, "cite").open());
		text("Bibliography style", "Zotero style ID, such as apa, chicago-author-date or ieee.", "bibliographyStyle", "apa");
		text("Locale", "Language for formatted citations and bibliographies.", "locale", "en-US");
		toggle("Format with zotero.org", "When Zotero desktop isn't available, send item requests to zotero.org to format them. Off: an unformatted line is inserted.", "formatWithWeb");
		toggle("Create missing notes for links", "When linking to an item without a note, import it first.", "createNoteForLink");

		new Setting(containerEl).setName("Tools").setHeading();
		button("Migrate from Zotero Integration", "Dry run first: formats, templates, cite formats and ignored settings.", "Start", () => void this.plugin.startMigration());
		button("Template Doctor", "Check each import format's template.", "Check", () => void this.plugin.runDoctor());
	}
}
