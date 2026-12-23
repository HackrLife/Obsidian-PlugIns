import { describe, expect, it } from "vitest";
import {
	ELLIPSIS,
	EN_DASH,
	LEFT_DOUBLE,
	LEFT_SINGLE,
	RIGHT_DOUBLE,
	RIGHT_SINGLE,
	Rules,
	anyRuleOn,
	canTrigger,
	convertText,
	frontmatterEnd,
	isInsideInlineCode,
	isLineProtected,
	isOpeningContext,
	isTriggerChar,
	openCodeFenceLength,
	protectedLines,
	replacementForTyped,
	splitInlineCode,
} from "../src/logic";

const ALL: Rules = {
	doubleQuotes: true,
	singleQuotes: true,
	enDash: true,
	ellipsis: true,
};
const NONE: Rules = {
	doubleQuotes: false,
	singleQuotes: false,
	enDash: false,
	ellipsis: false,
};

describe("isOpeningContext", () => {
	it("opens at the start of a line", () => {
		expect(isOpeningContext("")).toBe(true);
	});
	it("opens after whitespace", () => {
		expect(isOpeningContext("said ")).toBe(true);
	});
	it("opens after an opening bracket", () => {
		expect(isOpeningContext("see (")).toBe(true);
	});
	it("opens after an em dash or guillemet", () => {
		expect(isOpeningContext("so\u2014")).toBe(true);
		expect(isOpeningContext("\u00AB")).toBe(true);
	});
	it("opens after an en dash", () => {
		expect(isOpeningContext(`so${EN_DASH}`)).toBe(true);
	});
	it("closes after a letter", () => {
		expect(isOpeningContext("word")).toBe(false);
	});
	it("closes after a closing curly double quote", () => {
		expect(isOpeningContext(`say ${LEFT_DOUBLE}hi${RIGHT_DOUBLE}`)).toBe(false);
	});
	it("closes after a digit or full stop", () => {
		expect(isOpeningContext("5")).toBe(false);
		expect(isOpeningContext("end.")).toBe(false);
	});
});

describe("isTriggerChar and canTrigger", () => {
	it("recognises the four trigger characters", () => {
		for (const c of ['"', "'", "-", "."]) expect(isTriggerChar(c)).toBe(true);
		expect(isTriggerChar("a")).toBe(false);
		expect(isTriggerChar(" ")).toBe(false);
	});
	it("ignores other characters even with all rules on", () => {
		expect(canTrigger("a", ALL)).toBe(false);
		expect(canTrigger("\n", ALL)).toBe(false);
	});
	it("follows each rule", () => {
		expect(canTrigger('"', { ...ALL, doubleQuotes: false })).toBe(false);
		expect(canTrigger("'", { ...ALL, singleQuotes: false })).toBe(false);
		expect(canTrigger("-", { ...ALL, enDash: false })).toBe(false);
		expect(canTrigger(".", { ...ALL, ellipsis: false })).toBe(false);
		expect(canTrigger(".", ALL)).toBe(true);
	});
});

describe("replacementForTyped", () => {
	it("opens a double quote after a space", () => {
		const r = replacementForTyped('"', "He said ", ALL);
		expect(r?.insert).toBe(LEFT_DOUBLE);
		expect(r?.deleteBefore).toBe(0);
	});
	it("closes a double quote after a word", () => {
		const r = replacementForTyped('"', 'He said "hello', ALL);
		expect(r?.insert).toBe(RIGHT_DOUBLE);
	});
	it("uses a closing single quote for an apostrophe", () => {
		const r = replacementForTyped("'", "don", ALL);
		expect(r?.insert).toBe(RIGHT_SINGLE);
	});
	it("opens a single quote at the start of a line", () => {
		const r = replacementForTyped("'", "", ALL);
		expect(r?.insert).toBe(LEFT_SINGLE);
	});
	it("closes a single quote after a digit", () => {
		expect(replacementForTyped("'", "5", ALL)?.insert).toBe(RIGHT_SINGLE);
	});
	it("turns a second hyphen into an en dash", () => {
		const r = replacementForTyped("-", "10-", ALL);
		expect(r).toEqual({ deleteBefore: 1, insert: EN_DASH, original: "--" });
	});
	it("does not convert a single hyphen", () => {
		expect(replacementForTyped("-", "well", ALL)).toBeNull();
	});
	it("leaves a third hyphen alone", () => {
		expect(replacementForTyped("-", "10--", ALL)).toBeNull();
	});
	it("leaves a fourth hyphen alone", () => {
		expect(replacementForTyped("-", "a---", ALL)).toBeNull();
	});
	it("turns a third dot into an ellipsis", () => {
		const r = replacementForTyped(".", "wait..", ALL);
		expect(r).toEqual({ deleteBefore: 2, insert: ELLIPSIS, original: "..." });
	});
	it("does not convert two dots", () => {
		expect(replacementForTyped(".", "wait.", ALL)).toBeNull();
	});
	it("leaves a fourth dot alone", () => {
		expect(replacementForTyped(".", "wait...", ALL)).toBeNull();
	});
	it("respects a switched off rule", () => {
		expect(replacementForTyped('"', "", { ...ALL, doubleQuotes: false })).toBeNull();
		expect(replacementForTyped("-", "a-", { ...ALL, enDash: false })).toBeNull();
		expect(replacementForTyped(".", "a..", { ...ALL, ellipsis: false })).toBeNull();
		expect(replacementForTyped("'", "a", { ...ALL, singleQuotes: false })).toBeNull();
	});
	it("opens a single quote before a leading apostrophe word", () => {
		// Known limitation: a leading apostrophe such as 'tis gets an opening glyph.
		expect(replacementForTyped("'", "it was ", ALL)?.insert).toBe(LEFT_SINGLE);
	});
});

describe("convertText", () => {
	it("converts quotes, dash and ellipsis", () => {
		const r = convertText('She said "hi" -- then left...', ALL);
		expect(r.text).toBe(
			`She said ${LEFT_DOUBLE}hi${RIGHT_DOUBLE} ${EN_DASH} then left${ELLIPSIS}`
		);
		expect(r.changes).toBe(4);
	});
	it("converts a range with a dash", () => {
		expect(convertText("10--12 miles", ALL).text).toBe(`10${EN_DASH}12 miles`);
	});
	it("handles apostrophes", () => {
		expect(convertText("it's fine", ALL).text).toBe(`it${RIGHT_SINGLE}s fine`);
	});
	it("handles a quoted phrase in single quotes", () => {
		expect(convertText("say 'fresh daily' now", ALL).text).toBe(
			`say ${LEFT_SINGLE}fresh daily${RIGHT_SINGLE} now`
		);
	});
	it("leaves inline code alone", () => {
		const r = convertText('use `"a"--b...` here "ok"', ALL);
		expect(r.text).toBe(`use \`"a"--b...\` here ${LEFT_DOUBLE}ok${RIGHT_DOUBLE}`);
		expect(r.changes).toBe(2);
	});
	it("leaves a double-backtick code span alone", () => {
		const r = convertText('a ``x ` "y"`` "z"', ALL);
		expect(r.text).toBe(`a \`\`x \` "y"\`\` ${LEFT_DOUBLE}z${RIGHT_DOUBLE}`);
	});
	it("leaves fenced code blocks alone", () => {
		const input = '"a"\n```\n"b"\n```\n"c"';
		const r = convertText(input, ALL);
		expect(r.text).toBe(
			`${LEFT_DOUBLE}a${RIGHT_DOUBLE}\n\`\`\`\n"b"\n\`\`\`\n${LEFT_DOUBLE}c${RIGHT_DOUBLE}`
		);
	});
	it("leaves tilde fenced code blocks alone", () => {
		const input = '~~~\n"b"\n~~~\n"c"';
		const r = convertText(input, ALL);
		expect(r.text).toBe(`~~~\n"b"\n~~~\n${LEFT_DOUBLE}c${RIGHT_DOUBLE}`);
	});
	it("keeps a fence open until a closing fence at least as long", () => {
		const input = '````\n"b"\n```\n"c"\n````\n"d"';
		const r = convertText(input, ALL);
		expect(r.text).toBe(
			`\`\`\`\`\n"b"\n\`\`\`\n"c"\n\`\`\`\`\n${LEFT_DOUBLE}d${RIGHT_DOUBLE}`
		);
	});
	it("does not close a backtick fence with tildes", () => {
		const input = '```\n"b"\n~~~\n"c"\n```\n"d"';
		const r = convertText(input, ALL);
		expect(r.text).toBe(
			`\`\`\`\n"b"\n~~~\n"c"\n\`\`\`\n${LEFT_DOUBLE}d${RIGHT_DOUBLE}`
		);
	});
	it("leaves longer hyphen runs and dot runs alone", () => {
		expect(convertText("a --- b .... c", ALL).text).toBe("a --- b .... c");
	});
	it("leaves a double hyphen alone when the prefix ends with a hyphen", () => {
		expect(convertText("--x", ALL, "-").text).toBe("--x");
	});
	it("reports no changes when nothing matches", () => {
		expect(convertText("plain text", ALL)).toEqual({ text: "plain text", changes: 0 });
	});
	it("applies no changes when every rule is off", () => {
		expect(convertText('"x" -- y...', NONE).changes).toBe(0);
	});
	it("only applies rules that are on", () => {
		const r = convertText('"x" -- y...', { ...NONE, ellipsis: true });
		expect(r.text).toBe(`"x" -- y${ELLIPSIS}`);
	});
	it("uses the prefix to face a leading quote", () => {
		expect(convertText('"x"', ALL, "word").text.startsWith(RIGHT_DOUBLE)).toBe(true);
		expect(convertText('"x"', ALL, "word ").text.startsWith(LEFT_DOUBLE)).toBe(true);
	});
	it("does not convert text that starts inside an open code span", () => {
		const r = convertText('"a" b` and "c"', ALL, "see `");
		expect(r.text).toBe(`"a" b\` and ${LEFT_DOUBLE}c${RIGHT_DOUBLE}`);
		expect(r.changes).toBe(2);
	});
	it("leaves everything alone when the open code span never closes", () => {
		const r = convertText('"a" -- b', ALL, "see `");
		expect(r).toEqual({ text: '"a" -- b', changes: 0 });
	});
});

describe("splitInlineCode", () => {
	it("splits plain and code segments", () => {
		expect(splitInlineCode("a `b` c")).toEqual([
			{ text: "a ", code: false },
			{ text: "`b`", code: true },
			{ text: " c", code: false },
		]);
	});
	it("treats an unmatched backtick as plain text", () => {
		expect(splitInlineCode("a ` b")).toEqual([{ text: "a ` b", code: false }]);
	});
	it("handles a multi-backtick span containing a single backtick", () => {
		expect(splitInlineCode("a ``b ` c`` d")).toEqual([
			{ text: "a ", code: false },
			{ text: "``b ` c``", code: true },
			{ text: " d", code: false },
		]);
	});
});

describe("isInsideInlineCode", () => {
	it("is true after an unmatched backtick", () => {
		expect(isInsideInlineCode("use `foo")).toBe(true);
	});
	it("is false after a closed span", () => {
		expect(isInsideInlineCode("use `foo` bar")).toBe(false);
	});
	it("is false with no backticks", () => {
		expect(isInsideInlineCode("plain")).toBe(false);
	});
	it("is true inside a double-backtick span", () => {
		expect(isInsideInlineCode("use ``foo ` bar")).toBe(true);
	});
	it("is false after a closed double-backtick span", () => {
		expect(isInsideInlineCode("use ``foo ` bar`` baz")).toBe(false);
	});
});

describe("openCodeFenceLength", () => {
	it("returns the length of the open run", () => {
		expect(openCodeFenceLength("a ``b")).toBe(2);
		expect(openCodeFenceLength("a `b`")).toBe(0);
		expect(openCodeFenceLength("plain")).toBe(0);
	});
});

describe("frontmatterEnd", () => {
	it("finds the closing marker", () => {
		expect(frontmatterEnd(["---", "title: x", "---", "body"])).toBe(2);
	});
	it("accepts three dots as the closing marker", () => {
		expect(frontmatterEnd(["---", "title: x", "...", "body"])).toBe(2);
	});
	it("accepts an empty frontmatter block", () => {
		expect(frontmatterEnd(["---", "---", "body"])).toBe(1);
	});
	it("treats an unclosed block with a key as frontmatter being typed", () => {
		expect(frontmatterEnd(["---", "title: x", "body"])).toBe(2);
	});
	it("does not treat a leading horizontal rule as frontmatter", () => {
		expect(frontmatterEnd(["---", "Some text here", "more", "---", "end"])).toBe(-1);
	});
	it("returns -1 for a note that does not start with a rule", () => {
		expect(frontmatterEnd(["text", "---", "title: x", "---"])).toBe(-1);
	});
	it("treats a lone opening marker as frontmatter being typed", () => {
		expect(frontmatterEnd(["---"])).toBe(0);
	});
});

describe("protectedLines", () => {
	it("protects frontmatter", () => {
		const flags = protectedLines(["---", "title: x", "---", "body"]);
		expect(flags).toEqual([true, true, true, false]);
	});
	it("protects fenced code blocks", () => {
		const flags = protectedLines(["a", "```js", "b", "```", "c"]);
		expect(flags).toEqual([false, true, true, true, false]);
	});
	it("protects tilde fenced code blocks", () => {
		const flags = protectedLines(["a", "~~~", "b", "~~~", "c"]);
		expect(flags).toEqual([false, true, true, true, false]);
	});
	it("does not close a tilde fence with backticks", () => {
		const flags = protectedLines(["~~~", "a", "```", "b", "~~~", "c"]);
		expect(flags).toEqual([true, true, true, true, true, false]);
	});
	it("does not close a fence with a shorter one", () => {
		const flags = protectedLines(["````", "a", "```", "b", "````", "c"]);
		expect(flags).toEqual([true, true, true, true, true, false]);
	});
	it("closes a fence with a longer one", () => {
		const flags = protectedLines(["```", "a", "`````", "b"]);
		expect(flags).toEqual([true, true, true, false]);
	});
	it("does not close a fence with a line that has an info string", () => {
		const flags = protectedLines(["```", "a", "```js", "b", "```", "c"]);
		expect(flags).toEqual([true, true, true, true, true, false]);
	});
	it("does not treat a lone leading rule followed by text as frontmatter", () => {
		const flags = protectedLines(["---", "text"]);
		expect(flags).toEqual([false, false]);
	});
	it("does not protect text between two horizontal rules", () => {
		const flags = protectedLines(["---", "Some prose here", "---", "after"]);
		expect(flags).toEqual([false, false, false, false]);
	});
	it("protects an unclosed fence to the end", () => {
		const flags = protectedLines(["```", "a", "b"]);
		expect(flags).toEqual([true, true, true]);
	});
	it("keeps frontmatter quotes out of conversion by line flags", () => {
		const lines = ["---", 'title: "x"', "---", '"y"'];
		const flags = protectedLines(lines);
		const converted = lines.map((l, i) =>
			flags[i] ? l : convertText(l, ALL).text
		);
		expect(converted[1]).toBe('title: "x"');
		expect(converted[3]).toBe(`${LEFT_DOUBLE}y${RIGHT_DOUBLE}`);
	});
});

describe("isLineProtected", () => {
	it("is true for a line inside frontmatter that is still open", () => {
		expect(isLineProtected(["---", "title: x"], 1)).toBe(true);
	});
	it("is true for a frontmatter line when the block closes later", () => {
		expect(isLineProtected(["---", "title: x", "tags: [a]", "---", "body"], 1)).toBe(true);
	});
	it("is false for a body line after frontmatter", () => {
		expect(isLineProtected(["---", "title: x", "---", "body"], 3)).toBe(false);
	});
	it("is false for a line after a lone rule followed by ordinary text", () => {
		expect(isLineProtected(["---", "Some text", "more text"], 2)).toBe(false);
	});
	it("is true for a line inside an open fence", () => {
		expect(isLineProtected(["text", "```", "code"], 2)).toBe(true);
	});
	it("is false for an out of range target", () => {
		expect(isLineProtected([], 0)).toBe(false);
		expect(isLineProtected(["a"], 3)).toBe(false);
	});
});

describe("anyRuleOn", () => {
	it("detects all rules off", () => {
		expect(anyRuleOn(NONE)).toBe(false);
		expect(anyRuleOn({ ...NONE, enDash: true })).toBe(true);
	});
});
