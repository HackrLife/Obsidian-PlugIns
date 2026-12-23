import { describe, expect, it } from "vitest";
import {
	DEFAULT_SETTINGS,
	allRemote,
	buildImage,
	clampZoom,
	collectImages,
	fenceStateAt,
	findImages,
	formatPresets,
	imageAtColumn,
	isRemoteUrl,
	nextPresetWidth,
	parseAltText,
	parsePresets,
	pickByTargetOccurrence,
	pickOnlyLocal,
	pickUniqueByTarget,
	pickUniqueImage,
	resetImage,
	sanitizeSettings,
	sourceStillMatches,
	withCaption,
} from "../src/logic";

describe("parsePresets", () => {
	it("parses a simple list", () => {
		expect(parsePresets("200, 400, 600, 800")).toEqual({ presets: [200, 400, 600, 800], invalid: [] });
	});
	it("ignores invalid entries and reports them", () => {
		const r = parsePresets("200, abc, 400, -5, 12");
		expect(r.presets).toEqual([200, 400]);
		expect(r.invalid).toEqual(["abc", "-5", "12"]);
	});
	it("removes duplicates and sorts", () => {
		expect(parsePresets("600, 200, 600").presets).toEqual([200, 600]);
	});
	it("handles empty input", () => {
		expect(parsePresets("")).toEqual({ presets: [], invalid: [] });
	});
	it("rejects huge values", () => {
		expect(parsePresets("99999").invalid).toEqual(["99999"]);
	});
	it("rejects decimals", () => {
		const r = parsePresets("200, 3.5");
		expect(r.presets).toEqual([200]);
		expect(r.invalid).toEqual(["3.5"]);
	});
	it("accepts the range limits", () => {
		expect(parsePresets("20, 4000").presets).toEqual([20, 4000]);
		expect(parsePresets("19, 4001").invalid).toEqual(["19", "4001"]);
	});
	it("formats presets back to text", () => {
		expect(formatPresets([200, 400])).toBe("200, 400");
	});
});

describe("findImages", () => {
	it("finds a plain wiki image", () => {
		const r = findImages("![[photo.png]]");
		expect(r).toHaveLength(1);
		expect(r[0].target).toBe("photo.png");
		expect(r[0].width).toBeNull();
		expect(r[0].caption).toBe("");
		expect(r[0].raw).toBe("![[photo.png]]");
	});
	it("reads width and alignment from a wiki image", () => {
		const r = findImages("![[photo.png|center|400]]");
		expect(r[0].width).toBe(400);
		expect(r[0].align).toBe("center");
	});
	it("keeps alt text that is not a modifier", () => {
		const r = findImages("![[photo.png|South bed|600]]");
		expect(r[0].alt).toBe("South bed");
		expect(r[0].width).toBe(600);
	});
	it("reads a caption from the link text", () => {
		const r = findImages("![[photo.png|right|400|cap:South bed after digging]]");
		expect(r[0].caption).toBe("South bed after digging");
		expect(r[0].align).toBe("right");
		expect(r[0].width).toBe(400);
	});
	it("finds markdown images", () => {
		const r = findImages("text ![alt|300](img/a.jpg) more");
		expect(r[0].kind).toBe("markdown");
		expect(r[0].width).toBe(300);
		expect(r[0].alt).toBe("alt");
	});
	it("handles markdown targets with spaces in angle brackets", () => {
		const r = findImages("![a](<my pics/a b.png>)");
		expect(r).toHaveLength(1);
		expect(r[0].target).toBe("my pics/a b.png");
	});
	it("handles markdown targets with parentheses", () => {
		const r = findImages("![a](pics/photo (1).png) after");
		expect(r).toHaveLength(1);
		expect(r[0].target).toBe("pics/photo (1).png");
		expect(r[0].end).toBe("![a](pics/photo (1).png)".length);
	});
	it("handles percent-encoded markdown targets", () => {
		const r = findImages("![a](my%20pics/a%20b.png)");
		expect(r).toHaveLength(1);
		expect(r[0].target).toBe("my%20pics/a%20b.png");
	});
	it("marks remote images", () => {
		const r = findImages("![x](https://example.com/a.png)");
		expect(r[0].remote).toBe(true);
	});
	it("ignores non image embeds", () => {
		expect(findImages("![[note]]")).toHaveLength(0);
		expect(findImages("![[doc.pdf]]")).toHaveLength(0);
	});
	it("finds images inside a table row", () => {
		const r = findImages("| ![[a.png|200]] | text |");
		expect(r).toHaveLength(1);
		expect(r[0].width).toBe(200);
	});
	it("finds images inside a callout line", () => {
		const r = findImages("> ![[a.png]]");
		expect(r).toHaveLength(1);
	});
});

describe("callout lines", () => {
	it("keeps the quote prefix outside the image range", () => {
		const line = "> ![[a.png|200]] after";
		const img = findImages(line)[0];
		expect(line.slice(0, img.start)).toBe("> ");
		expect(img.raw).toBe("![[a.png|200]]");
	});
	it("adds a caption inside a callout without touching the prefix", () => {
		const line = "> ![[a.png|200]]";
		const img = findImages(line)[0];
		const next = line.slice(0, img.start) + withCaption(img, "Bed") + line.slice(img.end);
		expect(next).toBe("> ![[a.png|200|cap:Bed]]");
	});
	it("resets an image inside a nested callout line", () => {
		const line = "> > ![[a.png|right|400|cap:Bed]]";
		const img = findImages(line)[0];
		const next = line.slice(0, img.start) + resetImage(img) + line.slice(img.end);
		expect(next).toBe("> > ![[a.png]]");
	});
	it("resets a markdown image inside a callout line", () => {
		const line = "> ![alt|center|300](a.png)";
		const img = findImages(line)[0];
		const next = line.slice(0, img.start) + resetImage(img) + line.slice(img.end);
		expect(next).toBe("> ![alt](a.png)");
	});
});

describe("remote images in tables and callouts", () => {
	it("flags a remote image inside a table row", () => {
		const r = findImages("| ![x](https://example.com/a.png) | text |");
		expect(r).toHaveLength(1);
		expect(r[0].remote).toBe(true);
	});
	it("flags a remote image inside a callout line", () => {
		const r = findImages("> ![x](http://example.com/a.png)");
		expect(r[0].remote).toBe(true);
	});
	it("flags data urls as outside the vault", () => {
		const r = findImages("![x](data:image/png;base64,AAAA)");
		expect(r).toHaveLength(1);
		expect(r[0].remote).toBe(true);
	});
	it("returns the remote image from imageAtColumn so commands can report it", () => {
		const r = imageAtColumn("| ![x](https://example.com/a.png) |", 4);
		expect(r?.remote).toBe(true);
	});
	it("keeps a local and a remote image on one row apart", () => {
		const r = findImages("| ![[a.png]] | ![x](https://example.com/b.png) |");
		expect(r).toHaveLength(2);
		expect(r[0].remote).toBe(false);
		expect(r[1].remote).toBe(true);
	});
});

describe("table rows with escaped pipes", () => {
	it("reads a wiki image written with escaped pipes", () => {
		const r = findImages("| ![[a.png\\|center\\|200]] | x |");
		expect(r).toHaveLength(1);
		expect(r[0].target).toBe("a.png");
		expect(r[0].align).toBe("center");
		expect(r[0].width).toBe(200);
		expect(r[0].escaped).toBe(true);
	});
	it("writes a resized wiki image with escaped pipes", () => {
		const img = findImages("| ![[a.png\\|200]] | x |")[0];
		expect(buildImage(img, 400, "right")).toBe("![[a.png\\|right\\|400]]");
	});
	it("writes a caption with escaped pipes", () => {
		const img = findImages("| ![[a.png\\|200]] |")[0];
		expect(withCaption(img, "Row")).toBe("![[a.png\\|200\\|cap:Row]]");
	});
	it("reads a markdown image with escaped pipes", () => {
		const r = findImages("| ![alt\\|300](a.png) |");
		expect(r).toHaveLength(1);
		expect(r[0].alt).toBe("alt");
		expect(r[0].width).toBe(300);
		expect(r[0].escaped).toBe(true);
	});
	it("writes a markdown image with escaped pipes", () => {
		const img = findImages("| ![alt\\|300](a.png) |")[0];
		expect(buildImage(img, 600, "center")).toBe("![alt\\|center\\|600](a.png)");
	});
	it("resets an image in a table row and keeps the escaping style", () => {
		const img = findImages("| ![[a.png\\|Bed\\|200]] |")[0];
		expect(resetImage(img)).toBe("![[a.png\\|Bed]]");
	});
	it("uses plain pipes for an image outside a table", () => {
		const img = findImages("![[a.png|200]]")[0];
		expect(img.escaped).toBe(false);
		expect(buildImage(img, 400, null)).toBe("![[a.png|400]]");
	});
	it("parses alt text read from an embed that uses escaped pipes", () => {
		const r = parseAltText("center\\|400\\|cap:Bed");
		expect(r.align).toBe("center");
		expect(r.width).toBe(400);
		expect(r.caption).toBe("Bed");
	});
	it("reads escaped pipes inside a callout table row", () => {
		const line = "> | ![[a.png\\|right\\|300]] | x |";
		const r = findImages(line);
		expect(r).toHaveLength(1);
		expect(r[0].align).toBe("right");
		expect(r[0].width).toBe(300);
		expect(line.slice(0, r[0].start)).toBe("> | ");
	});
});

describe("numeric alt text", () => {
	it("keeps a numeric alt text when a size follows", () => {
		const img = findImages("![2024|300](a.png)")[0];
		expect(img.alt).toBe("2024");
		expect(img.width).toBe(300);
		expect(buildImage(img, 600, null)).toBe("![2024|600](a.png)");
	});
	it("keeps a numeric alt text when the size is removed", () => {
		const img = findImages("![2024|300](a.png)")[0];
		const text = resetImage(img);
		const again = findImages(text)[0];
		expect(again.alt).toBe("2024");
		expect(again.width).toBeNull();
	});
	it("keeps a numeric alt text when a caption is added", () => {
		const img = findImages("![2024|300](a.png)")[0];
		const again = findImages(withCaption(img, "Bed"))[0];
		expect(again.alt).toBe("2024");
		expect(again.width).toBe(300);
		expect(again.caption).toBe("Bed");
	});
	it("keeps a numeric alt text with a caption and no size", () => {
		const img = findImages("![2024|300](a.png)")[0];
		const text = buildImage(img, null, null, "Bed");
		const again = findImages(text)[0];
		expect(again.alt).toBe("2024");
		expect(again.width).toBeNull();
		expect(again.caption).toBe("Bed");
	});
	it("treats a lone number in markdown alt text as the size", () => {
		const img = findImages("![300](a.png)")[0];
		expect(img.width).toBe(300);
		expect(img.alt).toBe("");
	});
});

describe("alignment words as alt text", () => {
	it("keeps the word right as alt text when it leads a markdown image", () => {
		const img = findImages("![right|300](a.png)")[0];
		expect(img.alt).toBe("right");
		expect(img.align).toBeNull();
		expect(img.width).toBe(300);
	});
	it("keeps the alt word when the size is changed", () => {
		const img = findImages("![right|300](a.png)")[0];
		expect(buildImage(img, 600, null)).toBe("![right|600](a.png)");
	});
	it("keeps the alt word when everything is reset", () => {
		const img = findImages("![center|300](a.png)")[0];
		const again = findImages(resetImage(img))[0];
		expect(again.alt).toBe("center");
		expect(again.align).toBeNull();
		expect(again.width).toBeNull();
	});
	it("still reads a later alignment word as alignment", () => {
		const img = findImages("![photo|right|300](a.png)")[0];
		expect(img.alt).toBe("photo");
		expect(img.align).toBe("right");
	});
	it("reads the centre spelling as centre alignment", () => {
		expect(parseAltText("centre|400").align).toBe("center");
		expect(findImages("![[a.png|centre|400]]")[0].align).toBe("center");
	});
});

describe("imageAtColumn", () => {
	it("picks the image under the cursor", () => {
		const line = "![[a.png]] and ![[b.png]]";
		expect(imageAtColumn(line, 18)?.target).toBe("b.png");
	});
	it("falls back to the first image", () => {
		expect(imageAtColumn("hello ![[a.png]]", 0)?.target).toBe("a.png");
	});
	it("returns null with no image", () => {
		expect(imageAtColumn("plain text", 3)).toBeNull();
	});
	it("returns a remote image so commands can report it", () => {
		const r = imageAtColumn("![x](https://example.com/a.png)", 2);
		expect(r?.remote).toBe(true);
	});
});

describe("buildImage", () => {
	it("sets width on a wiki image", () => {
		const img = findImages("![[a.png]]")[0];
		expect(buildImage(img, 400, null)).toBe("![[a.png|400]]");
	});
	it("sets alignment and width and keeps alt", () => {
		const img = findImages("![[a.png|South bed]]")[0];
		expect(buildImage(img, 600, "right")).toBe("![[a.png|South bed|right|600]]");
	});
	it("keeps an existing caption when resizing", () => {
		const img = findImages("![[a.png|400|cap:Hello]]")[0];
		expect(buildImage(img, 800, img.align)).toBe("![[a.png|800|cap:Hello]]");
	});
	it("updates a markdown image", () => {
		const img = findImages("![alt](pics/a.png)")[0];
		expect(buildImage(img, 200, "center")).toBe("![alt|center|200](pics/a.png)");
	});
	it("wraps markdown targets that contain spaces", () => {
		const img = findImages("![alt](<my pics/a.png>)")[0];
		expect(buildImage(img, 200, null)).toBe("![alt|200](<my pics/a.png>)");
	});
	it("resets size, alignment and caption", () => {
		const img = findImages("![[a.png|South bed|right|600|cap:Hello]]")[0];
		expect(resetImage(img)).toBe("![[a.png|South bed]]");
	});
	it("round trips an existing size change", () => {
		const img = findImages("![[a.png|400]]")[0];
		expect(buildImage(img, 800, img.align)).toBe("![[a.png|800]]");
	});
});

describe("captions", () => {
	it("adds a caption to a wiki image", () => {
		const img = findImages("![[a.png|400]]")[0];
		expect(withCaption(img, "South bed")).toBe("![[a.png|400|cap:South bed]]");
	});
	it("replaces an existing caption", () => {
		const img = findImages("![[a.png|cap:Old]]")[0];
		expect(withCaption(img, "New")).toBe("![[a.png|cap:New]]");
	});
	it("removes the caption when the text is empty", () => {
		const img = findImages("![[a.png|400|cap:Old]]")[0];
		expect(withCaption(img, "   ")).toBe("![[a.png|400]]");
	});
	it("does nothing when removing a missing caption", () => {
		const img = findImages("![[a.png|400]]")[0];
		expect(withCaption(img, "")).toBe("![[a.png|400]]");
	});
	it("sanitizes characters that would break the link", () => {
		const img = findImages("![[a.png]]")[0];
		expect(withCaption(img, "  a | b [c] \\ d  ")).toBe("![[a.png|cap:a b c d]]");
	});
	it("adds a caption to a markdown image", () => {
		const img = findImages("![alt](a.png)")[0];
		expect(withCaption(img, "Hello")).toBe("![alt|cap:Hello](a.png)");
	});
	it("keeps a percent-encoded markdown target through a caption round trip", () => {
		const img = findImages("![alt|300](my%20pics/a%20b.png)")[0];
		const text = withCaption(img, "Bed");
		expect(text).toBe("![alt|300|cap:Bed](my%20pics/a%20b.png)");
		const again = findImages(text)[0];
		expect(again.caption).toBe("Bed");
		expect(again.width).toBe(300);
		expect(again.target).toBe("my%20pics/a%20b.png");
	});
	it("keeps a caption inside a table row link", () => {
		const img = findImages("| ![[a.png|200]] | x |")[0];
		expect(withCaption(img, "Row")).toBe("![[a.png|200|cap:Row]]");
	});
});

describe("parseAltText", () => {
	it("reads alignment, width and caption", () => {
		const r = parseAltText("right|400|cap:South bed");
		expect(r.align).toBe("right");
		expect(r.width).toBe(400);
		expect(r.caption).toBe("South bed");
		expect(r.alt).toBe("");
	});
	it("keeps real alt text", () => {
		const r = parseAltText("South bed|600");
		expect(r.alt).toBe("South bed");
		expect(r.width).toBe(600);
		expect(r.align).toBeNull();
	});
	it("returns empty values for an untouched image", () => {
		const r = parseAltText("photo.png");
		expect(r.align).toBeNull();
		expect(r.width).toBeNull();
		expect(r.caption).toBe("");
	});
	it("handles empty text", () => {
		expect(parseAltText("")).toEqual({ width: null, align: null, caption: "", alt: "" });
	});
});

describe("fenced code blocks", () => {
	it("marks lines inside a backtick fence", () => {
		const lines = ["text", "```", "![[a.png]]", "```", "![[b.png]]"];
		expect(fenceStateAt(lines)).toEqual([false, true, true, true, false]);
	});
	it("marks lines inside a tilde fence", () => {
		const lines = ["~~~", "![[a.png]]", "~~~", "after"];
		expect(fenceStateAt(lines)).toEqual([true, true, true, false]);
	});
	it("does not close a backtick fence with tildes", () => {
		const lines = ["```", "~~~", "![[a.png]]", "```", "end"];
		expect(fenceStateAt(lines)).toEqual([true, true, true, true, false]);
	});
	it("treats an unclosed fence as running to the end", () => {
		const lines = ["```js", "![[a.png]]"];
		expect(fenceStateAt(lines)).toEqual([true, true]);
	});
	it("skips images inside fences when collecting", () => {
		const items = collectImages(["![[a.png]]", "```", "![[b.png]]", "```", "![[c.png]]"]);
		expect(items.map((i) => i.image.target)).toEqual(["a.png", "c.png"]);
	});
});

describe("sourceStillMatches", () => {
	it("is true when the line is unchanged", () => {
		const line = "text ![[a.png|200]] more";
		const img = findImages(line)[0];
		expect(sourceStillMatches(line, img)).toBe(true);
	});
	it("is false when the image text changed", () => {
		const img = findImages("text ![[a.png|200]] more")[0];
		expect(sourceStillMatches("text ![[a.png|400]] more", img)).toBe(false);
	});
	it("is false when the image moved on the line", () => {
		const img = findImages("text ![[a.png|200]] more")[0];
		expect(sourceStillMatches("longer text ![[a.png|200]] more", img)).toBe(false);
	});
	it("is false when the line is shorter than the stored range", () => {
		const img = findImages("![[a.png|200]]")[0];
		expect(sourceStillMatches("![[a", img)).toBe(false);
	});
});

describe("pickUniqueImage", () => {
	const resolveMap: Record<string, string> = {
		"a.png": "pics/a.png",
		"b.png": "pics/b.png",
	};
	const resolve = (i: { target: string }): string | null => resolveMap[i.target] ?? null;

	it("picks the single image whose file matches", () => {
		const imgs = findImages("![[a.png]] ![[b.png]]");
		expect(pickUniqueImage(imgs, "pics/b.png", resolve)?.target).toBe("b.png");
	});
	it("returns null when two images resolve to the same file", () => {
		const imgs = findImages("![[a.png|200]] ![[a.png|400]]");
		expect(pickUniqueImage(imgs, "pics/a.png", resolve)).toBeNull();
	});
	it("returns null when nothing matches", () => {
		const imgs = findImages("![[a.png]]");
		expect(pickUniqueImage(imgs, "pics/z.png", resolve)).toBeNull();
	});
	it("returns null for an empty list", () => {
		expect(pickUniqueImage([], "pics/a.png", resolve)).toBeNull();
	});
	it("ignores remote images", () => {
		const imgs = findImages("![x](https://example.com/a.png)");
		expect(pickUniqueImage(imgs, "pics/a.png", () => "pics/a.png")).toBeNull();
	});
});

describe("pickUniqueByTarget", () => {
	it("picks the one image whose target matches", () => {
		const imgs = findImages("![[a.png]] ![[b.png]]");
		expect(pickUniqueByTarget(imgs, "b.png")?.target).toBe("b.png");
	});
	it("returns null when the target is repeated", () => {
		const imgs = findImages("![[a.png|200]] ![[a.png|400]]");
		expect(pickUniqueByTarget(imgs, "a.png")).toBeNull();
	});
	it("matches percent-encoded targets", () => {
		const imgs = findImages("![a](my%20pics/a%20b.png)");
		expect(pickUniqueByTarget(imgs, "my pics/a b.png")).not.toBeNull();
	});
	it("matches a wiki target with a folder prefix", () => {
		const imgs = findImages("![[attachments/a.png|300]]");
		expect(pickUniqueByTarget(imgs, "a.png")?.width).toBe(300);
	});
	it("matches a bare name against a folder path", () => {
		const imgs = findImages("![[attachments/a.png]]");
		expect(pickUniqueByTarget(imgs, "a.png")).not.toBeNull();
	});
	it("does not match a different file with a similar tail", () => {
		const imgs = findImages("![[xa.png]]");
		expect(pickUniqueByTarget(imgs, "a.png")).toBeNull();
	});
});

describe("missing files", () => {
	it("picks the n-th missing image by name when the name repeats", () => {
		const imgs = findImages("![[gone.png|200]] ![[gone.png|400]]");
		expect(pickByTargetOccurrence(imgs, "gone.png", 0)?.width).toBe(200);
		expect(pickByTargetOccurrence(imgs, "gone.png", 1)?.width).toBe(400);
	});
	it("skips images with other names when counting", () => {
		const imgs = findImages("![[gone.png|200]] ![[other.png]] ![[gone.png|400]]");
		expect(pickByTargetOccurrence(imgs, "gone.png", 1)?.width).toBe(400);
	});
	it("returns null when the occurrence is out of range", () => {
		const imgs = findImages("![[gone.png]]");
		expect(pickByTargetOccurrence(imgs, "gone.png", 1)).toBeNull();
		expect(pickByTargetOccurrence(imgs, "gone.png", -1)).toBeNull();
	});
	it("matches a missing file whose link has a folder prefix", () => {
		const imgs = findImages("![[old/gone.png|300]]");
		expect(pickByTargetOccurrence(imgs, "gone.png", 0)?.width).toBe(300);
	});
	it("ignores remote images when counting by name", () => {
		const imgs = findImages("![x](https://example.com/gone.png) ![[gone.png|200]]");
		expect(pickByTargetOccurrence(imgs, "gone.png", 0)?.width).toBe(200);
	});
	it("resets a missing image link to its plain form", () => {
		const img = findImages("![[gone.png|right|400|cap:Old]]")[0];
		expect(resetImage(img)).toBe("![[gone.png]]");
	});
});

describe("collectImages, pickOnlyLocal and allRemote", () => {
	it("collects images with their line numbers", () => {
		const items = collectImages(["text", "![[a.png]]", "", "![[b.png]] ![[c.png]]"]);
		expect(items.map((i) => i.line)).toEqual([1, 3, 3]);
		expect(items.map((i) => i.image.target)).toEqual(["a.png", "b.png", "c.png"]);
	});
	it("returns an empty list for a note with no images", () => {
		expect(collectImages(["no images here", "none here either"])).toEqual([]);
	});
	it("picks the single image", () => {
		const items = collectImages(["![[a.png]]"]);
		expect(pickOnlyLocal(items)?.image.target).toBe("a.png");
	});
	it("returns null when several local images exist", () => {
		const items = collectImages(["![[a.png]]", "![[b.png]]"]);
		expect(pickOnlyLocal(items)).toBeNull();
	});
	it("picks the one local image when the others are remote", () => {
		const items = collectImages(["![x](https://example.com/r.png)", "![[a.png]]"]);
		expect(pickOnlyLocal(items)?.image.target).toBe("a.png");
	});
	it("returns the lone remote image so the caller can report it", () => {
		const items = collectImages(["![x](https://example.com/r.png)"]);
		expect(pickOnlyLocal(items)?.image.remote).toBe(true);
	});
	it("returns null for an empty list", () => {
		expect(pickOnlyLocal([])).toBeNull();
	});
	it("reports a list of only remote images", () => {
		const items = collectImages(["![x](https://example.com/a.png)", "![y](https://example.com/b.png)"]);
		expect(allRemote(items)).toBe(true);
		expect(pickOnlyLocal(items)).toBeNull();
	});
	it("does not report a mixed or empty list as all remote", () => {
		expect(allRemote(collectImages(["![[a.png]]", "![y](https://example.com/b.png)"]))).toBe(false);
		expect(allRemote([])).toBe(false);
	});
});

describe("nextPresetWidth", () => {
	it("moves to the next larger preset", () => {
		expect(nextPresetWidth(400, [200, 400, 600])).toBe(600);
	});
	it("wraps to the first preset", () => {
		expect(nextPresetWidth(600, [200, 400, 600])).toBe(200);
	});
	it("starts at the first preset when unsized", () => {
		expect(nextPresetWidth(null, [400, 200])).toBe(200);
	});
	it("returns null with no presets", () => {
		expect(nextPresetWidth(100, [])).toBeNull();
	});
});

describe("helpers", () => {
	it("detects remote urls", () => {
		expect(isRemoteUrl("https://a.com/x.png")).toBe(true);
		expect(isRemoteUrl("pics/x.png")).toBe(false);
	});
	it("treats data, blob and protocol-relative sources as outside the vault", () => {
		expect(isRemoteUrl("data:image/png;base64,AAAA")).toBe(true);
		expect(isRemoteUrl("blob:https://x/abc")).toBe(true);
		expect(isRemoteUrl("//example.com/a.png")).toBe(true);
	});
	it("clamps zoom", () => {
		expect(clampZoom(100)).toBe(8);
		expect(clampZoom(0.01)).toBe(0.2);
		expect(clampZoom(NaN)).toBe(1);
	});
});

describe("sanitizeSettings", () => {
	it("returns defaults for bad input", () => {
		expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
	});
	it("keeps valid saved values", () => {
		const s = sanitizeSettings({ presets: [300], defaultAlignment: "right", toolbarMode: "click", wheelZoom: false, showCaption: false });
		expect(s.presets).toEqual([300]);
		expect(s.defaultAlignment).toBe("right");
		expect(s.toolbarMode).toBe("click");
		expect(s.wheelZoom).toBe(false);
		expect(s.showCaption).toBe(false);
	});
	it("drops invalid values", () => {
		const s = sanitizeSettings({ presets: ["a"], defaultAlignment: "up" });
		expect(s.presets).toEqual(DEFAULT_SETTINGS.presets);
		expect(s.defaultAlignment).toBe("left");
	});
	it("filters out of range and non integer presets", () => {
		const s = sanitizeSettings({ presets: [10, 250.5, 300, 5000, 300] });
		expect(s.presets).toEqual([300]);
	});
	it("sorts and removes duplicate presets", () => {
		const s = sanitizeSettings({ presets: [600, 200, 600] });
		expect(s.presets).toEqual([200, 600]);
	});
	it("falls back to defaults when no preset is valid", () => {
		const s = sanitizeSettings({ presets: [1, 99999] });
		expect(s.presets).toEqual(DEFAULT_SETTINGS.presets);
	});
});
