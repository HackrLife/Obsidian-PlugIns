# Table of Contents

Turns a `toc` code block into a linked list of the headings in the current note. The list updates as you write, in reading view and live preview.

## Use

1. Open a note that has headings.
2. Run "Insert block at cursor" from the command palette.
3. A `toc` block appears and renders as a nested list of links.
4. Select an entry to scroll to that heading.

## Block options

````
```toc
title: Contents
minLevel: 2
maxLevel: 3
numbered: false
collapse: false
```
````

- `minLevel`: lowest heading level to list, 1 to 6.
- `maxLevel`: highest heading level to list, 1 to 6.
- `title`: optional title shown above the list.
- `numbered`: `true` or `false`. `true` gives a numbered list.
- `collapse`: `true` or `false`. `true` starts nested levels collapsed.

Options in the block override the defaults in settings. A mistake in the block shows a one-line explanation instead of the list.

## Commands

- Insert block at cursor
- Insert block with title
- Copy block to clipboard

## Settings

- Minimum heading level (default 2)
- Maximum heading level (default 4)
- Default title (default empty)
- Numbered list (default off)
- Collapse nested levels (default off)

## Notes

- Lines starting with `#` inside code blocks are not treated as headings.
- Headings with links or formatting appear as plain text.
- Several `toc` blocks in one note each render on their own.
- Works on desktop and mobile. No network access.

## Install

Search for **Table of Contents** in **Settings → Community plugins → Browse**, then select Install and Enable.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/table-of-contents/`, then enable the plugin in Settings.

## Build from source

```bash
npm install
npm run build
```

## License

MIT © Dev Das
