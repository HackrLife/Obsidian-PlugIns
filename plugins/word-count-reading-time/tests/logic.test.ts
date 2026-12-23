import { describe, expect, it } from "vitest";
import {
	DEFAULT_READING_SPEED,
	applyCountOptions,
	computeNoteStats,
	computeStats,
	countWords,
	formatNumber,
	formatReadingTime,
	formatStatus,
	formatWords,
	normalizeLineEndings,
	parseReadingSpeedInput,
	sanitizeReadingSpeed,
	stripCodeBlocks,
	stripComments,
	stripCommentsOutsideCode,
	stripFrontMatter,
} from "../src/logic";

const none = { countCode: false, countFrontMatter: false, countComments: false };
const all = { countCode: true, countFrontMatter: true, countComments: true };

describe("countWords", () => {
	it("returns 0 for an empty string", () => {
		expect(countWords("")).toBe(0);
		expect(countWords("   \n\t ")).toBe(0);
	});

	it("counts simple words", () => {
		expect(countWords("one two three")).toBe(3);
	});

	it("handles multiple spaces and newlines", () => {
		expect(countWords("one   two\n\nthree\tfour")).toBe(4);
	});

	it("does not count lone punctuation", () => {
		expect(countWords("hello - world ... !")).toBe(2);
	});

	it("counts each CJK character as one word", () => {
		expect(countWords("你好世界")).toBe(4);
		expect(countWords("こんにちは")).toBe(5);
		expect(countWords("안녕")).toBe(2);
	});

	it("mixes CJK and spaced words", () => {
		expect(countWords("hello 世界 friend")).toBe(4);
	});
});

describe("computeStats", () => {
	it("counts characters with and without spaces", () => {
		const stats = computeStats("ab cd\nef");
		expect(stats.words).toBe(3);
		expect(stats.characters).toBe(8);
		expect(stats.charactersNoSpaces).toBe(6);
	});

	it("returns zeros for empty text", () => {
		expect(computeStats("")).toEqual({ words: 0, characters: 0, charactersNoSpaces: 0 });
	});

	it("treats CRLF line endings like LF", () => {
		expect(computeStats("ab cd\r\nef")).toEqual(computeStats("ab cd\nef"));
	});
});

describe("normalizeLineEndings", () => {
	it("converts CRLF and lone CR to LF", () => {
		expect(normalizeLineEndings("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
	});
});

describe("stripFrontMatter", () => {
	it("removes a leading front matter block", () => {
		const text = "---\ntitle: Hello\ntags: a\n---\nBody text here";
		expect(stripFrontMatter(text)).toBe("Body text here");
	});

	it("leaves text without front matter unchanged", () => {
		expect(stripFrontMatter("Just a note")).toBe("Just a note");
	});

	it("does not strip a horizontal rule in the middle", () => {
		const text = "Intro\n---\nmore\n---\nend";
		expect(stripFrontMatter(text)).toBe(text);
	});

	it("handles CRLF line endings", () => {
		const text = "---\r\ntitle: Hello\r\n---\r\nBody text";
		expect(stripFrontMatter(text)).toBe("Body text");
	});

	it("keeps an unterminated block as body text", () => {
		const text = "---\ntitle: Hello\nno closing line";
		expect(stripFrontMatter(text)).toBe(text);
	});

	it("handles front matter that ends the file", () => {
		expect(stripFrontMatter("---\ntitle: x\n---")).toBe("");
	});
});

describe("stripCodeBlocks", () => {
	it("removes fenced code blocks", () => {
		const text = "before\n```js\nconst a = 1;\nconst b = 2;\n```\nafter";
		expect(stripCodeBlocks(text)).toBe("before\nafter");
	});

	it("removes tilde fences", () => {
		const text = "a\n~~~\ncode here\n~~~\nb";
		expect(stripCodeBlocks(text)).toBe("a\nb");
	});

	it("treats an unclosed fence as code to the end", () => {
		const text = "a\n```\ncode\nmore code";
		expect(stripCodeBlocks(text)).toBe("a");
	});

	it("handles CRLF line endings", () => {
		const text = "a\r\n```\r\ncode\r\n```\r\nb";
		expect(stripCodeBlocks(text)).toBe("a\nb");
	});

	it("supports indented fences up to three spaces", () => {
		const text = "a\n   ```\ncode\n   ```\nb";
		expect(stripCodeBlocks(text)).toBe("a\nb");
	});

	it("does not close a fence with a shorter fence", () => {
		const text = "a\n````\ncode\n```\nstill code\n````\nb";
		expect(stripCodeBlocks(text)).toBe("a\nb");
	});

	it("does not close a backtick fence with tildes", () => {
		const text = "a\n```\ncode\n~~~\nmore\n```\nb";
		expect(stripCodeBlocks(text)).toBe("a\nb");
	});
});

describe("stripComments", () => {
	it("removes inline and multiline comments", () => {
		expect(stripComments("a %%hidden words%% b")).toBe("a   b");
		expect(stripComments("a\n%%\nline one\nline two\n%%\nb")).toBe("a\n \nb");
	});

	it("leaves an unterminated comment marker as text", () => {
		expect(countWords(stripComments("a %% not closed b"))).toBe(4);
	});
});

describe("stripCommentsOutsideCode", () => {
	it("removes comments in normal text", () => {
		expect(countWords(stripCommentsOutsideCode("a %%hidden words%% b"))).toBe(2);
	});

	it("does not treat %% inside a code block as a comment start", () => {
		const text = "before\n```\nprintf %% done\n```\nafter %% hidden %% end";
		const result = stripCommentsOutsideCode(text);
		expect(result).toContain("printf %% done");
		expect(result).not.toContain("hidden");
		expect(countWords(result)).toBe(5);
	});
});

describe("comments and code blocks together", () => {
	it("keeps text after a code block that contains %%", () => {
		const text = "before\n```\nuse %% here\n```\nafter words stay";
		expect(computeNoteStats(text, none).words).toBe(4);
	});

	it("counts the text between a %% in code and a later %% in prose", () => {
		const text = "one\n```\nx %% y\n```\ntwo three\n%% note %%\nfour";
		expect(computeNoteStats(text, none).words).toBe(4);
	});

	it("keeps the code %% text when code is counted and comments are not", () => {
		const text = "one\n```\nx %% y\n```\ntwo";
		const stats = computeNoteStats(text, { ...none, countCode: true });
		expect(applyCountOptions(text, { ...none, countCode: true })).toContain("x %% y");
		expect(stats.words).toBe(4);
	});
});

describe("count options", () => {
	const note = "---\ntitle: Test note\n---\nHello world\n```\ncode block words\n```\n%% secret comment %%\nend";

	it("excludes front matter, code and comments by default", () => {
		expect(computeNoteStats(note, none).words).toBe(3);
	});

	it("includes code blocks when enabled", () => {
		expect(computeNoteStats(note, { ...none, countCode: true }).words).toBe(6);
	});

	it("includes front matter when enabled", () => {
		expect(computeNoteStats(note, { ...none, countFrontMatter: true }).words).toBe(6);
	});

	it("includes comments when enabled", () => {
		expect(computeNoteStats(note, { ...none, countComments: true }).words).toBe(5);
	});

	it("includes everything when all are enabled", () => {
		const text = applyCountOptions(note, all);
		expect(text).toBe(note);
	});

	it("gives the same counts for CRLF input", () => {
		const crlf = note.replace(/\n/g, "\r\n");
		expect(computeNoteStats(crlf, none).words).toBe(3);
		expect(computeNoteStats(crlf, all).words).toBe(computeNoteStats(note, all).words);
	});
});

describe("reading time", () => {
	it("shows less than one minute for short notes", () => {
		expect(formatReadingTime(100, 230)).toBe("< 1 min");
		expect(formatReadingTime(0, 230)).toBe("< 1 min");
	});

	it("rounds to the nearest minute", () => {
		expect(formatReadingTime(1248, 230)).toBe("5 min");
		expect(formatReadingTime(1380, 230)).toBe("6 min");
	});

	it("falls back to the default speed for zero", () => {
		expect(formatReadingTime(2300, 0)).toBe("10 min");
	});
});

describe("reading speed input", () => {
	it("accepts positive numbers", () => {
		expect(parseReadingSpeedInput("200")).toBe(200);
		expect(parseReadingSpeedInput(" 180 ")).toBe(180);
	});

	it("rejects zero, blank and invalid input", () => {
		expect(parseReadingSpeedInput("0")).toBeNull();
		expect(parseReadingSpeedInput("")).toBeNull();
		expect(parseReadingSpeedInput("abc")).toBeNull();
		expect(parseReadingSpeedInput("-5")).toBeNull();
	});

	it("sanitizes stored values", () => {
		expect(sanitizeReadingSpeed(0)).toBe(DEFAULT_READING_SPEED);
		expect(sanitizeReadingSpeed("")).toBe(DEFAULT_READING_SPEED);
		expect(sanitizeReadingSpeed(undefined)).toBe(DEFAULT_READING_SPEED);
		expect(sanitizeReadingSpeed(300)).toBe(300);
	});
});

describe("formatting", () => {
	it("formats numbers with separators", () => {
		expect(formatNumber(1248)).toBe("1,248");
	});

	it("uses singular and plural", () => {
		expect(formatWords(1)).toBe("1 word");
		expect(formatWords(0)).toBe("0 words");
		expect(formatWords(1248)).toBe("1,248 words");
	});
});

describe("formatStatus", () => {
	const note = { words: 1248, characters: 7391, charactersNoSpaces: 6102 };
	const opts = { showReadingTime: true, showCharacters: false, wordsPerMinute: 230 };

	it("shows words and reading time for a note", () => {
		expect(formatStatus(note, null, opts)).toBe("1,248 words · 5 min");
	});

	it("shows 0 words for an empty note", () => {
		const empty = { words: 0, characters: 0, charactersNoSpaces: 0 };
		expect(formatStatus(empty, null, opts)).toBe("0 words");
	});

	it("shows the selection count with the note reading time", () => {
		const sel = { words: 48, characters: 280, charactersNoSpaces: 232 };
		expect(formatStatus(note, sel, opts)).toBe("48 of 1,248 words · 5 min");
	});

	it("hides reading time when turned off", () => {
		expect(formatStatus(note, null, { ...opts, showReadingTime: false })).toBe("1,248 words");
	});

	it("adds characters when turned on", () => {
		expect(formatStatus(note, null, { ...opts, showCharacters: true })).toBe(
			"1,248 words · 7,391 characters · 5 min"
		);
	});

	it("shows selection characters when turned on", () => {
		const sel = { words: 48, characters: 280, charactersNoSpaces: 232 };
		expect(formatStatus(note, sel, { ...opts, showCharacters: true })).toBe(
			"48 of 1,248 words · 280 characters · 5 min"
		);
	});

	it("falls back to the note count for a selection with no words", () => {
		const sel = { words: 0, characters: 3, charactersNoSpaces: 3 };
		expect(formatStatus(note, sel, opts)).toBe("1,248 words · 5 min");
	});

	it("uses the singular for one selected word", () => {
		const one = { words: 1, characters: 4, charactersNoSpaces: 4 };
		const small = { words: 1, characters: 4, charactersNoSpaces: 4 };
		expect(formatStatus(small, one, { ...opts, showReadingTime: false })).toBe("1 of 1 word");
	});
});
