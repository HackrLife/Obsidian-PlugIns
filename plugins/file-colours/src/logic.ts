export type ColourKey =
	| "red"
	| "orange"
	| "yellow"
	| "green"
	| "teal"
	| "blue"
	| "purple"
	| "pink";

export const COLOUR_KEYS: ColourKey[] = [
	"red",
	"orange",
	"yellow",
	"green",
	"teal",
	"blue",
	"purple",
	"pink",
];

export const DEFAULT_NAMES: Record<ColourKey, string> = {
	red: "Red",
	orange: "Orange",
	yellow: "Yellow",
	green: "Green",
	teal: "Teal",
	blue: "Blue",
	purple: "Purple",
	pink: "Pink",
};

export type ColourMap = Record<string, ColourKey>;

export interface FileColoursSettings {
	showInExplorer: boolean;
	showOnTabs: boolean;
	inheritFromFolder: boolean;
	names: Record<ColourKey, string>;
	colours: ColourMap;
}

export const DEFAULT_SETTINGS: FileColoursSettings = {
	showInExplorer: true,
	showOnTabs: true,
	inheritFromFolder: false,
	names: { ...DEFAULT_NAMES },
	colours: {},
};

export function isColourKey(value: unknown): value is ColourKey {
	return (
		typeof value === "string" &&
		(COLOUR_KEYS as string[]).indexOf(value) !== -1
	);
}

/** Build a clean settings object from whatever was loaded from disk. */
export function normaliseSettings(raw: unknown): FileColoursSettings {
	const result: FileColoursSettings = {
		showInExplorer: DEFAULT_SETTINGS.showInExplorer,
		showOnTabs: DEFAULT_SETTINGS.showOnTabs,
		inheritFromFolder: DEFAULT_SETTINGS.inheritFromFolder,
		names: { ...DEFAULT_NAMES },
		colours: {},
	};
	if (!raw || typeof raw !== "object") return result;
	const data = raw as Record<string, unknown>;
	if (typeof data.showInExplorer === "boolean") {
		result.showInExplorer = data.showInExplorer;
	}
	if (typeof data.showOnTabs === "boolean") {
		result.showOnTabs = data.showOnTabs;
	}
	if (typeof data.inheritFromFolder === "boolean") {
		result.inheritFromFolder = data.inheritFromFolder;
	}
	if (data.names && typeof data.names === "object") {
		const names = data.names as Record<string, unknown>;
		for (const key of COLOUR_KEYS) {
			const value = names[key];
			if (typeof value === "string" && value.trim() !== "") {
				result.names[key] = value;
			}
		}
	}
	if (data.colours && typeof data.colours === "object") {
		const colours = data.colours as Record<string, unknown>;
		for (const path of Object.keys(colours)) {
			const value = colours[path];
			if (isColourKey(value)) result.colours[path] = value;
		}
	}
	return result;
}

/** Name to show for a colour. Empty names fall back to the default. */
export function colourName(
	names: Record<ColourKey, string>,
	key: ColourKey
): string {
	const value = names[key];
	if (typeof value === "string" && value.trim() !== "") return value.trim();
	return DEFAULT_NAMES[key];
}

/** Parent folder path of a vault path, or "" for the vault root. */
export function parentPath(path: string): string {
	const index = path.lastIndexOf("/");
	if (index <= 0) return "";
	return path.slice(0, index);
}

/**
 * Colour that applies to a path. A direct colour always wins. When
 * inheritance is on, the nearest coloured ancestor folder is used.
 */
export function resolveColour(
	colours: ColourMap,
	path: string,
	inherit: boolean
): ColourKey | null {
	const direct = colours[path];
	if (direct) return direct;
	if (!inherit) return null;
	let current = parentPath(path);
	while (current !== "") {
		const found = colours[current];
		if (found) return found;
		current = parentPath(current);
	}
	return null;
}

export function setColour(
	colours: ColourMap,
	path: string,
	key: ColourKey
): ColourMap {
	return { ...colours, [path]: key };
}

export function clearColour(colours: ColourMap, path: string): ColourMap {
	if (!(path in colours)) return colours;
	const next: ColourMap = { ...colours };
	delete next[path];
	return next;
}

/** Move an entry, and every entry beneath it, from one path to another. */
export function renamePath(
	colours: ColourMap,
	oldPath: string,
	newPath: string
): ColourMap {
	if (oldPath === newPath) return colours;
	const next: ColourMap = {};
	const prefix = oldPath + "/";
	for (const path of Object.keys(colours)) {
		if (path === oldPath) {
			next[newPath] = colours[path];
		} else if (path.startsWith(prefix)) {
			next[newPath + "/" + path.slice(prefix.length)] = colours[path];
		} else {
			next[path] = colours[path];
		}
	}
	return next;
}

/** Remove an entry, and every entry beneath it. */
export function removePath(colours: ColourMap, path: string): ColourMap {
	const next: ColourMap = {};
	const prefix = path + "/";
	for (const key of Object.keys(colours)) {
		if (key === path || key.startsWith(prefix)) continue;
		next[key] = colours[key];
	}
	return next;
}

export function countColours(colours: ColourMap): number {
	return Object.keys(colours).length;
}

export function describeCount(count: number): string {
	if (count === 0) {
		return "No files have a colour yet. Right-click a file to add one.";
	}
	if (count === 1) return "1 file or folder has a colour.";
	return `${count} files and folders have a colour.`;
}

export function confirmClearText(count: number): string {
	if (count === 1) return "This will remove the colour from 1 file or folder.";
	return `This will remove the colour from ${count} files and folders.`;
}
