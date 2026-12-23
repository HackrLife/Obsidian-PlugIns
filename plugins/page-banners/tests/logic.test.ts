import { describe, expect, it } from "vitest";
import {
	DEFAULT_BANNER_SETTINGS,
	bannerFrontmatterValue,
	candidatePaths,
	clamp,
	clampHeight,
	clampPosition,
	detectEol,
	filterImagePaths,
	findFrontmatter,
	formatBannerLink,
	getExtension,
	isImagePath,
	isRecord,
	isWebAddress,
	missingMessage,
	parseBannerValue,
	parseSettings,
	positionFromDrag,
	positionLabel,
	readFrontmatterKey,
	readPosition,
	removeFrontmatterKeys,
	setFrontmatterKey,
	stepPosition,
	stripHeadingPart,
} from "../src/logic";

describe("clamp helpers", () => {
	it("clamps numbers and handles NaN", () => {
		expect(clamp(5, 0, 10)).toBe(5);
		expect(clamp(-3, 0, 10)).toBe(0);
		expect(clamp(30, 0, 10)).toBe(10);
		expect(clamp(Number.NaN, 2, 10)).toBe(2);
	});

	it("clamps position to 0..100 and rounds", () => {
		expect(clampPosition(-10)).toBe(0);
		expect(clampPosition(140)).toBe(100);
		expect(clampPosition(42.6)).toBe(43);
	});

	it("clamps height to 80..400", () => {
		expect(clampHeight(10)).toBe(80);
		expect(clampHeight(900)).toBe(400);
		expect(clampHeight(200)).toBe(200);
	});
});

describe("settings parsing", () => {
	it("returns defaults for missing or invalid data", () => {
		expect(parseSettings(null)).toEqual(DEFAULT_BANNER_SETTINGS);
		expect(parseSettings("text")).toEqual(DEFAULT_BANNER_SETTINGS);
		expect(parseSettings([1, 2])).toEqual(DEFAULT_BANNER_SETTINGS);
	});

	it("keeps valid values and clamps numbers", () => {
		const out = parseSettings({
			height: 900,
			defaultPosition: 20,
			showInEditing: false,
			rounded: false,
		});
		expect(out.height).toBe(400);
		expect(out.defaultPosition).toBe(20);
		expect(out.showInEditing).toBe(false);
		expect(out.showInReading).toBe(true);
		expect(out.rounded).toBe(false);
	});

	it("ignores values of the wrong type", () => {
		const out = parseSettings({ height: "tall", showInReading: "yes", defaultPosition: Number.NaN });
		expect(out).toEqual(DEFAULT_BANNER_SETTINGS);
	});

	it("tells records from other values", () => {
		expect(isRecord({ a: 1 })).toBe(true);
		expect(isRecord(null)).toBe(false);
		expect(isRecord([])).toBe(false);
	});
});

describe("parseBannerValue", () => {
	it("parses wikilinks", () => {
		expect(parseBannerValue("[[cover.jpg]]")).toEqual({
			kind: "path",
			path: "cover.jpg",
			fromWikilink: true,
		});
	});

	it("parses wikilinks with alias and folder", () => {
		const out = parseBannerValue("[[img/cover.png|Cover]]");
		expect(out.kind).toBe("path");
		expect(out.path).toBe("img/cover.png");
	});

	it("parses embed wikilinks", () => {
		expect(parseBannerValue("![[cover.jpg]]").path).toBe("cover.jpg");
	});

	it("parses plain paths", () => {
		expect(parseBannerValue("  Attachments/cover.jpg ")).toEqual({
			kind: "path",
			path: "Attachments/cover.jpg",
			fromWikilink: false,
		});
	});

	it("parses markdown image syntax", () => {
		expect(parseBannerValue("![](Attachments/my%20cover.jpg)").path).toBe(
			"Attachments/my cover.jpg"
		);
	});

	it("parses markdown image syntax with angle brackets", () => {
		expect(parseBannerValue("![](<My Folder/cover.jpg>)").path).toBe("My Folder/cover.jpg");
	});

	it("keeps spaces inside wikilink names", () => {
		expect(parseBannerValue("[[My Folder/my cover.jpg]]").path).toBe("My Folder/my cover.jpg");
	});

	it("keeps a path with a bad percent sequence as typed", () => {
		expect(parseBannerValue("![](odd%zz.jpg)").path).toBe("odd%zz.jpg");
	});

	it("detects web addresses in any form", () => {
		expect(parseBannerValue("https://example.com/a.jpg").kind).toBe("url");
		expect(parseBannerValue("[[https://example.com/a.jpg]]").kind).toBe("url");
		expect(parseBannerValue("![](http://example.com/a.jpg)").kind).toBe("url");
		expect(parseBannerValue("www.example.com/a.jpg").kind).toBe("url");
	});

	it("returns empty for blank or non-string values", () => {
		expect(parseBannerValue("").kind).toBe("empty");
		expect(parseBannerValue("   ").kind).toBe("empty");
		expect(parseBannerValue(null).kind).toBe("empty");
		expect(parseBannerValue(12).kind).toBe("empty");
		expect(parseBannerValue("[[]]").kind).toBe("empty");
	});
});

describe("hash characters in paths", () => {
	it("keeps # in a plain path", () => {
		const out = parseBannerValue("Logos/C# logo.png");
		expect(out.kind).toBe("path");
		expect(out.path).toBe("Logos/C# logo.png");
		expect(candidatePaths(out)).toEqual(["Logos/C# logo.png"]);
	});

	it("keeps # in a markdown link target", () => {
		const out = parseBannerValue("![](C%23%20logo.png)");
		expect(out.path).toBe("C# logo.png");
		expect(candidatePaths(out)).toEqual(["C# logo.png"]);
	});

	it("keeps the full wikilink text first and offers the stripped text second", () => {
		const out = parseBannerValue("[[cover.jpg#x]]");
		expect(out.path).toBe("cover.jpg#x");
		expect(candidatePaths(out)).toEqual(["cover.jpg#x", "cover.jpg"]);
	});

	it("matches a wikilink to a file with # in its name before stripping", () => {
		const out = parseBannerValue("[[C# logo.png]]");
		expect(candidatePaths(out)[0]).toBe("C# logo.png");
		expect(candidatePaths(out)[1]).toBe("C");
	});

	it("strips only the heading part", () => {
		expect(stripHeadingPart("folder/a.jpg#section")).toBe("folder/a.jpg");
		expect(stripHeadingPart("a.jpg")).toBe("a.jpg");
	});

	it("gives no candidates for empty or web values", () => {
		expect(candidatePaths(parseBannerValue(""))).toEqual([]);
		expect(candidatePaths(parseBannerValue("https://example.com/a.jpg"))).toEqual([]);
	});
});

describe("unquoted wikilink in frontmatter", () => {
	it("reads the nested list that YAML makes from [[a.jpg]]", () => {
		const out = parseBannerValue([["a.jpg"]]);
		expect(out.kind).toBe("path");
		expect(out.path).toBe("a.jpg");
	});

	it("reads a nested list with a folder and an alias", () => {
		const out = parseBannerValue([["img/a.jpg|Cover"]]);
		expect(out.kind).toBe("path");
		expect(out.path).toBe("img/a.jpg");
	});

	it("treats a web address inside a nested list as a web address", () => {
		expect(parseBannerValue([["https://example.com/a.jpg"]]).kind).toBe("url");
	});

	it("does not treat other lists as links", () => {
		expect(parseBannerValue(["a.jpg"]).kind).toBe("empty");
		expect(parseBannerValue([]).kind).toBe("empty");
		expect(parseBannerValue([["a.jpg", "b.jpg"]]).kind).toBe("empty");
	});
});

describe("isWebAddress", () => {
	it("recognises schemes", () => {
		expect(isWebAddress("https://a.b")).toBe(true);
		expect(isWebAddress("data:image/png;base64,AAAA")).toBe(true);
		expect(isWebAddress("folder/a.png")).toBe(false);
	});
});

describe("image detection", () => {
	it("gets extensions in lower case", () => {
		expect(getExtension("a/b/Photo.JPG")).toBe("jpg");
		expect(getExtension("noext")).toBe("");
		expect(getExtension(".hidden")).toBe("");
	});

	it("accepts supported types only", () => {
		expect(isImagePath("a.png")).toBe(true);
		expect(isImagePath("a.webp")).toBe(true);
		expect(isImagePath("a.pdf")).toBe(false);
		expect(isImagePath("a.md")).toBe(false);
	});

	it("filters and sorts picker paths", () => {
		const out = filterImagePaths(["b.png", "notes.md", "a.jpg", "doc.pdf"], "");
		expect(out).toEqual(["a.jpg", "b.png"]);
		expect(filterImagePaths(["b.png", "a.jpg"], "B.P")).toEqual(["b.png"]);
		expect(filterImagePaths(["notes.md"], "")).toEqual([]);
	});
});

describe("positions", () => {
	it("moves the visible part opposite to the drag direction", () => {
		expect(positionFromDrag(50, 100, 120, 200)).toBe(40);
		expect(positionFromDrag(50, 100, 80, 200)).toBe(60);
	});

	it("clamps drags and handles zero travel", () => {
		expect(positionFromDrag(10, 0, 900, 100)).toBe(0);
		expect(positionFromDrag(90, 900, 0, 100)).toBe(100);
		expect(positionFromDrag(33, 0, 50, 0)).toBe(33);
	});

	it("steps by 5 and stays in range", () => {
		expect(stepPosition(50, 1)).toBe(55);
		expect(stepPosition(50, -1)).toBe(45);
		expect(stepPosition(98, 1)).toBe(100);
		expect(stepPosition(2, -1)).toBe(0);
	});

	it("adds up repeated steps from a remembered value", () => {
		let p = 50;
		p = stepPosition(p, 1);
		p = stepPosition(p, 1);
		p = stepPosition(p, 1);
		expect(p).toBe(65);
	});

	it("reads banner_y values", () => {
		expect(readPosition(42, 50)).toBe(42);
		expect(readPosition("30%", 50)).toBe(30);
		expect(readPosition("abc", 50)).toBe(50);
		expect(readPosition(undefined, 70)).toBe(70);
		expect(readPosition(null, 70)).toBe(70);
		expect(readPosition(500, 50)).toBe(100);
	});
});

describe("frontmatter editing", () => {
	it("creates a block when none exists", () => {
		expect(setFrontmatterKey("Hello", "banner", '"[[a.jpg]]"')).toBe(
			'---\nbanner: "[[a.jpg]]"\n---\nHello'
		);
	});

	it("adds a key to an existing block", () => {
		const out = setFrontmatterKey("---\ntitle: X\n---\nBody", "banner_y", "42");
		expect(out).toBe("---\ntitle: X\nbanner_y: 42\n---\nBody");
	});

	it("replaces an existing key", () => {
		const out = setFrontmatterKey("---\nbanner_y: 10\n---\nBody", "banner_y", "60");
		expect(out).toBe("---\nbanner_y: 60\n---\nBody");
	});

	it("replaces a key that spans several lines", () => {
		const out = setFrontmatterKey("---\nbanner:\n  - a\n  - b\ntitle: X\n---\nBody", "banner", "c");
		expect(out).toBe("---\nbanner: c\ntitle: X\n---\nBody");
	});

	it("removes keys and keeps others", () => {
		const out = removeFrontmatterKeys(
			'---\ntitle: X\nbanner: "[[a.jpg]]"\nbanner_y: 20\n---\nBody',
			["banner", "banner_y"]
		);
		expect(out).toBe("---\ntitle: X\n---\nBody");
	});

	it("removes a key that spans several lines", () => {
		const out = removeFrontmatterKeys(
			"---\ntitle: X\nbanner:\n  - a\n  - b\nbanner_y: 20\n---\nBody",
			["banner", "banner_y"]
		);
		expect(out).toBe("---\ntitle: X\n---\nBody");
	});

	it("removes only banner_y when asked", () => {
		const out = removeFrontmatterKeys('---\nbanner: "[[a.jpg]]"\nbanner_y: 20\n---\nBody', [
			"banner_y",
		]);
		expect(out).toBe('---\nbanner: "[[a.jpg]]"\n---\nBody');
	});

	it("drops an empty block after removal", () => {
		const out = removeFrontmatterKeys('---\nbanner: "[[a.jpg]]"\n---\nBody', ["banner"]);
		expect(out).toBe("Body");
	});

	it("leaves text without frontmatter unchanged", () => {
		expect(removeFrontmatterKeys("Just text", ["banner"])).toBe("Just text");
		expect(findFrontmatter(["Just text"])).toBeNull();
	});

	it("reads quoted values", () => {
		expect(readFrontmatterKey('---\nbanner: "[[a.jpg]]"\n---\n', "banner")).toBe("[[a.jpg]]");
		expect(readFrontmatterKey("---\ntitle: X\n---\n", "banner")).toBeNull();
	});
});

describe("line endings", () => {
	it("detects the line break style", () => {
		expect(detectEol("a\r\nb")).toBe("\r\n");
		expect(detectEol("a\nb")).toBe("\n");
	});

	it("keeps CRLF when adding a key", () => {
		const out = setFrontmatterKey("---\r\ntitle: X\r\n---\r\nBody", "banner_y", "42");
		expect(out).toBe("---\r\ntitle: X\r\nbanner_y: 42\r\n---\r\nBody");
	});

	it("keeps CRLF when removing keys", () => {
		const out = removeFrontmatterKeys(
			"---\r\ntitle: X\r\nbanner_y: 20\r\n---\r\nBody",
			["banner_y"]
		);
		expect(out).toBe("---\r\ntitle: X\r\n---\r\nBody");
	});

	it("reads keys from CRLF text without a trailing carriage return", () => {
		expect(readFrontmatterKey('---\r\nbanner: "[[a.jpg]]"\r\n---\r\n', "banner")).toBe("[[a.jpg]]");
	});

	it("creates a block with CRLF for CRLF notes", () => {
		expect(setFrontmatterKey("Hello\r\nWorld", "banner_y", "10")).toBe(
			"---\r\nbanner_y: 10\r\n---\r\nHello\r\nWorld"
		);
	});
});

describe("messages", () => {
	it("formats links and labels", () => {
		expect(formatBannerLink("cover.jpg")).toBe("[[cover.jpg]]");
		expect(bannerFrontmatterValue("cover.jpg")).toBe('"[[cover.jpg]]"');
		expect(positionLabel(42)).toBe("Drag to reposition \u00b7 42%");
	});

	it("names the missing file without its folder", () => {
		expect(missingMessage("img/cover.jpg")).toBe("Banner image not found: cover.jpg.");
	});

	it("hints at a missing extension", () => {
		expect(missingMessage("cover")).toBe(
			"Banner image not found: cover. Add the file extension, for example cover.jpg."
		);
	});
});
