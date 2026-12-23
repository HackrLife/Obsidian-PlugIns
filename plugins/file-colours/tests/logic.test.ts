import { describe, expect, it } from "vitest";
import {
	COLOUR_KEYS,
	DEFAULT_NAMES,
	clearColour,
	colourName,
	confirmClearText,
	countColours,
	describeCount,
	isColourKey,
	normaliseSettings,
	parentPath,
	removePath,
	renamePath,
	resolveColour,
	setColour,
} from "../src/logic";

describe("isColourKey", () => {
	it("accepts the eight colours", () => {
		for (const key of COLOUR_KEYS) expect(isColourKey(key)).toBe(true);
		expect(COLOUR_KEYS.length).toBe(8);
	});
	it("rejects other values", () => {
		expect(isColourKey("brown")).toBe(false);
		expect(isColourKey(3)).toBe(false);
		expect(isColourKey(null)).toBe(false);
	});
});

describe("normaliseSettings", () => {
	it("returns defaults for empty input", () => {
		const s = normaliseSettings(null);
		expect(s.showInExplorer).toBe(true);
		expect(s.showOnTabs).toBe(true);
		expect(s.inheritFromFolder).toBe(false);
		expect(s.names).toEqual(DEFAULT_NAMES);
		expect(s.colours).toEqual({});
	});
	it("keeps valid values and drops invalid ones", () => {
		const s = normaliseSettings({
			showInExplorer: false,
			showOnTabs: "yes",
			names: { red: "Urgent", blue: "  " },
			colours: { "a.md": "red", "b.md": "brown", "c.md": 5 },
		});
		expect(s.showInExplorer).toBe(false);
		expect(s.showOnTabs).toBe(true);
		expect(s.names.red).toBe("Urgent");
		expect(s.names.blue).toBe("Blue");
		expect(s.colours).toEqual({ "a.md": "red" });
	});
});

describe("colourName", () => {
	it("uses the custom name", () => {
		expect(colourName({ ...DEFAULT_NAMES, red: "Urgent" }, "red")).toBe(
			"Urgent"
		);
	});
	it("falls back to the default when empty", () => {
		expect(colourName({ ...DEFAULT_NAMES, green: "  " }, "green")).toBe(
			"Green"
		);
	});
});

describe("parentPath", () => {
	it("returns the parent folder", () => {
		expect(parentPath("a/b/c.md")).toBe("a/b");
		expect(parentPath("a/b")).toBe("a");
	});
	it("returns empty for root level", () => {
		expect(parentPath("note.md")).toBe("");
	});
});

describe("resolveColour", () => {
	const colours = { Projects: "blue", "Projects/Plan/a.md": "red" } as const;
	it("returns the direct colour", () => {
		expect(resolveColour({ ...colours }, "Projects/Plan/a.md", false)).toBe(
			"red"
		);
	});
	it("ignores folders when inheritance is off", () => {
		expect(resolveColour({ ...colours }, "Projects/Plan/b.md", false)).toBe(
			null
		);
	});
	it("uses the nearest coloured folder when inheritance is on", () => {
		expect(resolveColour({ ...colours }, "Projects/Plan/b.md", true)).toBe(
			"blue"
		);
	});
	it("prefers a direct colour over an inherited one", () => {
		expect(resolveColour({ ...colours }, "Projects/Plan/a.md", true)).toBe(
			"red"
		);
	});
	it("returns null when nothing applies", () => {
		expect(resolveColour({ ...colours }, "Other/x.md", true)).toBe(null);
	});
});

describe("setColour and clearColour", () => {
	it("sets without changing the original", () => {
		const base = {};
		const next = setColour(base, "a.md", "green");
		expect(next).toEqual({ "a.md": "green" });
		expect(base).toEqual({});
	});
	it("replaces an existing colour", () => {
		const next = setColour({ "a.md": "red" }, "a.md", "pink");
		expect(next["a.md"]).toBe("pink");
	});
	it("clears an entry", () => {
		expect(clearColour({ "a.md": "red", "b.md": "blue" }, "a.md")).toEqual({
			"b.md": "blue",
		});
	});
	it("returns the same object when nothing to clear", () => {
		const base = { "a.md": "red" } as const;
		expect(clearColour({ ...base }, "z.md")).toEqual(base);
	});
});

describe("renamePath", () => {
	it("moves a file entry", () => {
		expect(renamePath({ "a.md": "red" }, "a.md", "b/a.md")).toEqual({
			"b/a.md": "red",
		});
	});
	it("moves a folder and everything inside it", () => {
		const next = renamePath(
			{ Old: "blue", "Old/x.md": "red", "Older/y.md": "green" },
			"Old",
			"New"
		);
		expect(next).toEqual({
			New: "blue",
			"New/x.md": "red",
			"Older/y.md": "green",
		});
	});
	it("leaves unrelated entries alone", () => {
		const base = { "a.md": "red" } as const;
		expect(renamePath({ ...base }, "z.md", "y.md")).toEqual(base);
	});
});

describe("removePath", () => {
	it("removes a file entry", () => {
		expect(removePath({ "a.md": "red", "b.md": "blue" }, "a.md")).toEqual({
			"b.md": "blue",
		});
	});
	it("removes a folder and its children but not similar names", () => {
		const next = removePath(
			{ Dir: "red", "Dir/x.md": "blue", "Dir2/y.md": "green" },
			"Dir"
		);
		expect(next).toEqual({ "Dir2/y.md": "green" });
	});
});

describe("counts and wording", () => {
	it("counts entries", () => {
		expect(countColours({})).toBe(0);
		expect(countColours({ "a.md": "red", "b.md": "blue" })).toBe(2);
	});
	it("describes the empty state", () => {
		expect(describeCount(0)).toBe(
			"No files have a colour yet. Right-click a file to add one."
		);
	});
	it("describes one and many", () => {
		expect(describeCount(1)).toBe("1 file or folder has a colour.");
		expect(describeCount(7)).toBe("7 files and folders have a colour.");
	});
	it("words the confirmation with the count", () => {
		expect(confirmClearText(1)).toContain("1 file or folder");
		expect(confirmClearText(7)).toContain("7 files and folders");
	});
});
